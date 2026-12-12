import csv
import hashlib
import io
import json
import logging
import re
import uuid
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import INVOICES_DIR, QWEN_MODEL
from backend.db import add_audit_log, get_conn, init_db, row_to_email_dict, utcnow_iso
from backend.llm_queue import llm_queue, verify_models
from backend.pipeline import (
    analyze_email_live,
    analyze_general_email_live,
    run_deterministic_checks,
    run_general_deterministic_checks,
    verdict_from_score,
)
from backend.seed import seed_if_empty

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("faktura.main")

STATIC_DIR = Path(__file__).resolve().parent / "static"
EXTENSION_DIR = Path(__file__).resolve().parent.parent / "extension"
STATIC_DIR.mkdir(parents=True, exist_ok=True)

AVAILABLE_MODELS: list[str] = []


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global AVAILABLE_MODELS
    init_db()
    seed_if_empty()
    try:
        AVAILABLE_MODELS = await verify_models()
        logger.info("Verified %d LiteLLM models (chat=%s)", len(AVAILABLE_MODELS), QWEN_MODEL)
    except Exception as exc:
        logger.warning("Startup /v1/models check failed: %s", exc)
        AVAILABLE_MODELS = []
    yield


app = FastAPI(title="Везилка Фактура AI — Macedonian Invoice & Email Assistant", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(chrome-extension|moz-extension)://.*|^https://.*\.reporun\.finki\.net\.mk$|^http://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if EXTENSION_DIR.exists():
    app.mount("/extension", StaticFiles(directory=str(EXTENSION_DIR)), name="extension")


class DraftUpdateRequest(BaseModel):
    extracted: dict[str, Any]
    editor: str = "Reviewer"


class SignOffRequest(BaseModel):
    full_name: str = Field(..., min_length=2)
    role: str = Field(..., min_length=2)
    confirmed: bool
    extra_confirmed: bool = False


class QuarantineRequest(BaseModel):
    actor: str = "Security Reviewer"
    reason: str = "Потврдена сомнителна / измамна фактура"


class OverrideRequest(BaseModel):
    reviewer_name: str = Field(..., min_length=2)
    justification: str = Field(..., min_length=10)


class ActorRequest(BaseModel):
    actor: str = "Reviewer"


class QuickCheckRequest(BaseModel):
    sender_name: str = ""
    sender_email: str = ""
    subject: str = ""
    body: str = ""


class BatchScoreItem(BaseModel):
    sender_name: str = ""
    sender_email: str = ""
    subject: str = ""
    snippet: str = ""


class BatchScoreRequest(BaseModel):
    items: list[BatchScoreItem] = Field(..., max_length=120)


class FeedbackCreateRequest(BaseModel):
    email_id: Optional[int] = None
    sender_name: str = ""
    sender_email: str = ""
    subject: str = ""
    body: str = ""
    ai_score: Optional[int] = None
    ai_verdict: str = ""
    ai_flags: list[str] = Field(default_factory=list)
    user_label: str = Field(..., min_length=2, max_length=40)
    user_score: Optional[int] = Field(default=None, ge=1, le=10)
    user_note: str = ""
    reviewer: str = "user"


class VendorCreateRequest(BaseModel):
    name: str = Field(..., min_length=2)
    edb: str = Field(..., min_length=4)
    iban: str = Field(..., min_length=8)
    bank_name: str = ""
    expected_domain: str = ""
    notes: str = ""


@app.get("/", response_class=HTMLResponse)
async def serve_index():
    index_file = STATIC_DIR / "index.html"
    if not index_file.exists():
        return HTMLResponse("<h1>Faktura AI UI not built yet</h1>")
    return HTMLResponse(index_file.read_text(encoding="utf-8"))


@app.get("/extension-demo", response_class=HTMLResponse)
async def serve_extension_demo():
    demo_file = STATIC_DIR / "extension_demo.html"
    if not demo_file.exists():
        return HTMLResponse("<h1>Extension demo not found</h1>")
    return HTMLResponse(demo_file.read_text(encoding="utf-8"))


@app.get("/test-mail", response_class=HTMLResponse)
async def serve_test_mail():
    f = STATIC_DIR / "test_mail.html"
    if not f.exists():
        return HTMLResponse("<h1>Test mail page not found</h1>")
    return HTMLResponse(f.read_text(encoding="utf-8"))


@app.get("/download-extension")
async def download_extension(browser: str = "default"):
    """One-click download of vezilka-extension.zip; ?browser=brave adds incognito:split."""
    if not EXTENSION_DIR.exists():
        raise HTTPException(status_code=404, detail="Extension folder not found")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(EXTENSION_DIR.iterdir()):
            if p.is_file() and p.name != "README.md":
                if p.name == "manifest.json" and browser.lower() in ("brave", "chrome", "edge"):
                    mf = json.loads(p.read_text(encoding="utf-8"))
                    mf["incognito"] = "split"
                    # Chrome/Brave MV3 warns on Firefox-only background.scripts
                    if isinstance(mf.get("background"), dict):
                        mf["background"].pop("scripts", None)
                    zf.writestr("manifest.json", json.dumps(mf, ensure_ascii=False, indent=2))
                else:
                    zf.write(p, arcname=p.name)
    fname = "vezilka-extension-brave.zip" if browser.lower() in ("brave", "chrome", "edge") else "vezilka-extension.zip"
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "qwen_model": QWEN_MODEL,
        "models_verified": len(AVAILABLE_MODELS),
    }


@app.get("/api/status")
async def api_status():
    with get_conn() as conn:
        rows = conn.execute("SELECT status, COUNT(*) as cnt FROM emails GROUP BY status").fetchall()
        counts = {r["status"]: r["cnt"] for r in rows}
        audit_cnt = conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
        vendor_cnt = conn.execute("SELECT COUNT(*) FROM trusted_vendors").fetchone()[0]
        bl_cnt = conn.execute("SELECT COUNT(*) FROM blocklist").fetchone()[0]
        fb_cnt = conn.execute("SELECT COUNT(*) FROM training_feedback").fetchone()[0]
    return {
        "qwen_model": QWEN_MODEL,
        "available_models": AVAILABLE_MODELS,
        "queue": llm_queue.stats(),
        "counts": {
            "inbox": counts.get("inbox", 0),
            "quarantined": counts.get("quarantined", 0),
            "signed": counts.get("signed", 0),
            "deleted": counts.get("deleted", 0),
            "total": sum(counts.values()),
            "audit_events": audit_cnt,
            "trusted_vendors": vendor_cnt,
            "blocklist": bl_cnt,
            "training_feedback": fb_cnt,
        },
    }


@app.get("/api/emails")
async def list_emails(status: str = "all"):
    with get_conn() as conn:
        if status == "all":
            rows = conn.execute("SELECT * FROM emails ORDER BY id DESC").fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM emails WHERE status = ? ORDER BY id DESC", (status,)
            ).fetchall()
    return {"emails": [row_to_email_dict(r) for r in rows]}


@app.get("/api/emails/{email_id}")
async def get_email(email_id: int):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        audit = conn.execute(
            "SELECT * FROM audit_log WHERE email_id = ? ORDER BY id DESC", (email_id,)
        ).fetchall()
    return {
        "email": row_to_email_dict(row),
        "audit": [
            {
                "id": a["id"],
                "action": a["action"],
                "actor": a["actor"],
                "details": json.loads(a["details_json"] or "{}"),
                "created_at": a["created_at"],
            }
            for a in audit
        ],
    }


@app.get("/api/emails/{email_id}/attachment")
async def get_attachment(email_id: int):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT attachment_path, attachment_mime, attachment_filename FROM emails WHERE id = ?",
            (email_id,),
        ).fetchone()
    if not row or not row["attachment_path"]:
        raise HTTPException(status_code=404, detail="No attachment")
    p = Path(row["attachment_path"])
    if not p.exists():
        raise HTTPException(status_code=404, detail="Attachment file missing on disk")
    return FileResponse(str(p), media_type=row["attachment_mime"] or "image/png", filename=row["attachment_filename"])


@app.post("/api/emails/batch-score")
async def batch_score_emails(req: BatchScoreRequest):
    """Fast universal inbox-list phishing & safety scoring for browser extension badges (1/10 - 10/10)."""
    results = []
    with get_conn() as conn:
        db_rows = conn.execute(
            "SELECT sender_name, sender_email, subject, safety_score, safety_verdict, flags_json FROM emails WHERE status != 'deleted'"
        ).fetchall()
        blocklist_rows = [dict(r) for r in conn.execute("SELECT entry_type, value, reason FROM blocklist").fetchall()]

    db_by_email: dict[tuple[str, str], dict[str, Any]] = {}
    db_by_name: dict[tuple[str, str], dict[str, Any]] = {}
    for r in db_rows:
        se = (r["sender_email"] or "").lower().strip()
        sn = (r["sender_name"] or "").lower().strip()
        su = (r["subject"] or "").lower().strip()
        if se and su:
            db_by_email[(se, su)] = dict(r)
        if sn and su:
            db_by_name[(sn, su)] = dict(r)

    for item in req.items:
        se = item.sender_email.lower().strip()
        sn = item.sender_name.lower().strip()
        su = item.subject.lower().strip()

        # 1. Match already-analyzed email by (sender_email, subject) or (sender_name, subject)
        matched = (db_by_email.get((se, su)) if (se and su) else None) or (
            db_by_name.get((sn, su)) if (sn and su and not se) else None
        )
        if matched:
            try:
                flags = json.loads(matched.get("flags_json") or "[]")
            except Exception:
                flags = []
            results.append({
                "score": matched["safety_score"],
                "verdict": matched["safety_verdict"],
                "reason": flags[0] if flags else "Потврдено безбеден мејл",
            })
            continue

        # 2. Universal fast phishing heuristics (works for any email type)
        det_flags, score = run_general_deterministic_checks(
            item.sender_name, item.sender_email, item.subject, item.snippet, blocklist_rows=blocklist_rows
        )
        results.append({
            "score": score,
            "verdict": verdict_from_score(score),
            "reason": det_flags[0]["message"] if det_flags else "Нема детектирани фишинг индикатори",
        })

    return {"results": results}


@app.post("/api/emails/quick-check")
async def quick_check_email(req: QuickCheckRequest):
    """Universal AI phishing & email safety check for any open email."""
    s_email = req.sender_email.strip().lower()
    subj = req.subject.strip()
    body = req.body or ""
    if not s_email and not subj and not body.strip():
        raise HTTPException(status_code=400, detail="No email content detected on this tab")

    body_hash = hashlib.sha256(body[:1000].encode("utf-8", errors="ignore")).hexdigest()[:16]

    if s_email and subj:
        with get_conn() as conn:
            candidates = conn.execute(
                """
                SELECT * FROM emails
                WHERE LOWER(sender_email) = ? AND LOWER(subject) = LOWER(?)
                ORDER BY id DESC LIMIT 5
                """,
                (s_email, subj),
            ).fetchall()
            for row in candidates:
                d = row_to_email_dict(row)
                ex = d.get("extracted") or {}
                if ex.get("body_hash") == body_hash or (row["ocr_model_used"] == "seeded-ocr" and not body.strip()):
                    return {"email": d, "cached": True}

    analysis = await analyze_general_email_live(
        sender_name=req.sender_name or s_email or "Непознат испраќач",
        sender_email=s_email or "unknown@unknown.local",
        subject=subj or "(Без наслов)",
        body=body,
        run_ner=True,
    )
    analysis["extracted"]["body_hash"] = body_hash

    now = utcnow_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO emails (
                sender_name, sender_email, subject, body, received_at,
                status, prev_status, ocr_model_used, ocr_text, extracted_json,
                safety_score, safety_verdict, flags_json, deterministic_flags_json,
                ner_entities_json, processed_at
            ) VALUES (?, ?, ?, ?, ?, 'inbox', 'inbox', ?, '', ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                req.sender_name or s_email or "Непознат испраќач",
                s_email or "unknown@unknown.local",
                subj or "(Без наслов)",
                body[:12000],
                now,
                analysis["ocr_model_used"],
                json.dumps(analysis["extracted"], ensure_ascii=False),
                analysis["safety_score"],
                analysis["safety_verdict"],
                json.dumps(analysis["flags"], ensure_ascii=False),
                json.dumps(analysis["deterministic_flags"], ensure_ascii=False),
                json.dumps(analysis["ner_entities"], ensure_ascii=False),
                now,
            ),
        )
        new_id = cur.lastrowid
        add_audit_log(
            conn,
            new_id,
            "EXTENSION_PHISHING_CHECK",
            "browser-extension",
            {
                "safety_score": analysis["safety_score"],
                "verdict": analysis["safety_verdict"],
                "category": analysis["extracted"].get("category", ""),
            },
        )
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (new_id,)).fetchone()
    return {"email": row_to_email_dict(row), "cached": False}


@app.post("/api/emails/ingest")
async def ingest_email(
    sender_name: str = Form(...),
    sender_email: str = Form(...),
    subject: str = Form(...),
    body: str = Form(""),
    file: Optional[UploadFile] = File(None),
):
    saved_path: Optional[Path] = None
    filename = ""
    mime = "image/png"

    if file and file.filename:
        safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", file.filename)
        filename = f"{uuid.uuid4().hex[:8]}_{safe_name}"
        saved_path = INVOICES_DIR / filename
        mime = file.content_type or ("application/pdf" if safe_name.lower().endswith(".pdf") else "image/png")
        content = await file.read()
        if len(content) > 15 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="File too large (max 15 MB)")
        saved_path.write_bytes(content)

    try:
        analysis = await analyze_email_live(
            email_id=None,
            sender_name=sender_name,
            sender_email=sender_email,
            subject=subject,
            body=body,
            attachment_path=saved_path,
            attachment_mime=mime,
            run_ner=True,
        )
    except Exception as exc:
        logger.exception("Live ingest analysis failed")
        raise HTTPException(status_code=502, detail=f"AI pipeline error: {exc}")

    now = utcnow_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO emails (
                sender_name, sender_email, subject, body, received_at,
                attachment_filename, attachment_path, attachment_mime,
                status, prev_status, ocr_model_used, ocr_text, extracted_json,
                safety_score, safety_verdict, flags_json, deterministic_flags_json,
                ner_entities_json, processed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inbox', 'inbox', ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sender_name,
                sender_email,
                subject,
                body,
                now,
                filename,
                str(saved_path) if saved_path else "",
                mime,
                analysis["ocr_model_used"],
                analysis["ocr_text"],
                json.dumps(analysis["extracted"], ensure_ascii=False),
                analysis["safety_score"],
                analysis["safety_verdict"],
                json.dumps(analysis["flags"], ensure_ascii=False),
                json.dumps(analysis["deterministic_flags"], ensure_ascii=False),
                json.dumps(analysis["ner_entities"], ensure_ascii=False),
                now,
            ),
        )
        new_id = cur.lastrowid
        add_audit_log(
            conn,
            new_id,
            "LIVE_INGESTED",
            sender_email,
            {
                "ocr_model": analysis["ocr_model_used"],
                "safety_score": analysis["safety_score"],
                "verdict": analysis["safety_verdict"],
                "invoice_number": analysis["extracted"].get("invoice_number", ""),
            },
        )
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (new_id,)).fetchone()
    return {"email": row_to_email_dict(row)}


@app.post("/api/emails/{email_id}/analyze")
async def analyze_existing(email_id: int):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")

    att_path = Path(row["attachment_path"]) if row["attachment_path"] else None
    try:
        analysis = await analyze_email_live(
            email_id=email_id,
            sender_name=row["sender_name"],
            sender_email=row["sender_email"],
            subject=row["subject"],
            body=row["body"],
            attachment_path=att_path,
            attachment_mime=row["attachment_mime"] or "image/png",
            run_ner=True,
        )
    except Exception as exc:
        logger.exception("Live re-analysis failed for email %d", email_id)
        raise HTTPException(status_code=502, detail=f"AI pipeline error: {exc}")

    now = utcnow_iso()
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE emails SET
                ocr_model_used = ?,
                ocr_text = ?,
                extracted_json = ?,
                safety_score = ?,
                safety_verdict = ?,
                flags_json = ?,
                deterministic_flags_json = ?,
                ner_entities_json = ?,
                processed_at = ?
            WHERE id = ?
            """,
            (
                analysis["ocr_model_used"],
                analysis["ocr_text"],
                json.dumps(analysis["extracted"], ensure_ascii=False),
                analysis["safety_score"],
                analysis["safety_verdict"],
                json.dumps(analysis["flags"], ensure_ascii=False),
                json.dumps(analysis["deterministic_flags"], ensure_ascii=False),
                json.dumps(analysis["ner_entities"], ensure_ascii=False),
                now,
                email_id,
            ),
        )
        add_audit_log(
            conn,
            email_id,
            "LIVE_AI_ANALYZED",
            "system",
            {
                "ocr_model": analysis["ocr_model_used"],
                "qwen_model": QWEN_MODEL,
                "safety_score": analysis["safety_score"],
                "verdict": analysis["safety_verdict"],
            },
        )
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.patch("/api/emails/{email_id}/draft")
async def update_draft(email_id: int, req: DraftUpdateRequest):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        if row["status"] == "signed":
            raise HTTPException(status_code=409, detail="Signed invoices are immutable")

        det_flags, _ = run_deterministic_checks(email_id, row["sender_email"], req.extracted)
        conn.execute(
            "UPDATE emails SET extracted_json = ?, deterministic_flags_json = ? WHERE id = ?",
            (
                json.dumps(req.extracted, ensure_ascii=False),
                json.dumps(det_flags, ensure_ascii=False),
                email_id,
            ),
        )
        add_audit_log(
            conn,
            email_id,
            "DRAFT_EDITED",
            req.editor,
            {"invoice_number": req.extracted.get("invoice_number", ""), "total_amount": req.extracted.get("total_amount")},
        )
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.post("/api/emails/{email_id}/sign")
async def sign_off_email(email_id: int, req: SignOffRequest):
    if not req.confirmed:
        raise HTTPException(status_code=400, detail="Confirmation checkbox must be checked")

    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        if row["status"] == "quarantined":
            raise HTTPException(status_code=403, detail="Sign-off is locked on quarantined emails")
        if row["status"] == "deleted":
            raise HTTPException(status_code=403, detail="Restore email from Trash before signing")
        if row["status"] == "signed":
            raise HTTPException(status_code=409, detail="Already signed")

        score = row["safety_score"]
        has_override = bool((row["override_justification"] or "").strip())
        if score <= 3 and not has_override:
            raise HTTPException(
                status_code=403,
                detail="Critical Risk (1-3): Sign-off is locked unless an explicit written override is logged first.",
            )
        if 4 <= score <= 6 and not req.extra_confirmed:
            raise HTTPException(
                status_code=400,
                detail="Review Warning (4-6): Extra risk-acknowledgement checkbox is required.",
            )

        now = utcnow_iso()
        conn.execute(
            """
            UPDATE emails SET
                status = 'signed',
                signed_by_name = ?,
                signed_by_role = ?,
                signed_at = ?
            WHERE id = ?
            """,
            (req.full_name.strip(), req.role.strip(), now, email_id),
        )
        extracted = json.loads(row["extracted_json"] or "{}")
        add_audit_log(
            conn,
            email_id,
            "SIGNED_AND_CONFIRMED",
            f"{req.full_name.strip()} ({req.role.strip()})",
            {
                "invoice_number": extracted.get("invoice_number", ""),
                "total_amount": extracted.get("total_amount"),
                "currency": extracted.get("currency", "MKD"),
                "supplier_iban": extracted.get("supplier_iban", ""),
                "safety_score": score,
                "had_override": has_override,
            },
        )
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.post("/api/emails/{email_id}/quarantine")
async def quarantine_email(email_id: int, req: QuarantineRequest):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        extracted = json.loads(row["extracted_json"] or "{}")
        iban = (extracted.get("supplier_iban") or "").strip()
        now = utcnow_iso()

        conn.execute(
            "UPDATE emails SET status = 'quarantined', prev_status = status WHERE id = ?",
            (email_id,),
        )
        sender_norm = (row["sender_email"] or "").strip().lower()
        if sender_norm and sender_norm != "unknown@unknown.local":
            conn.execute(
                "INSERT OR IGNORE INTO blocklist (entry_type, value, reason, created_at) VALUES ('sender', ?, ?, ?)",
                (sender_norm, req.reason, now),
            )
        if iban:
            conn.execute(
                "INSERT OR IGNORE INTO blocklist (entry_type, value, reason, created_at) VALUES ('iban', ?, ?, ?)",
                (iban, req.reason, now),
            )
        add_audit_log(
            conn,
            email_id,
            "QUARANTINED_FRAUD",
            req.actor,
            {"sender_blocked": row["sender_email"], "iban_blocked": iban, "reason": req.reason},
        )
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.post("/api/emails/{email_id}/delete")
async def delete_email(email_id: int, req: ActorRequest):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        if row["status"] == "deleted":
            return {"email": row_to_email_dict(row)}
        conn.execute(
            "UPDATE emails SET prev_status = status, status = 'deleted' WHERE id = ?",
            (email_id,),
        )
        add_audit_log(conn, email_id, "SOFT_DELETED", req.actor, {"previous_status": row["status"]})
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.post("/api/emails/{email_id}/restore")
async def restore_email(email_id: int, req: ActorRequest):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        target = row["prev_status"] if row["prev_status"] in ("inbox", "quarantined", "signed") else "inbox"
        conn.execute("UPDATE emails SET status = ? WHERE id = ?", (target, email_id))
        add_audit_log(conn, email_id, "RESTORED_FROM_TRASH", req.actor, {"restored_to": target})
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.post("/api/emails/{email_id}/override")
async def override_flag(email_id: int, req: OverrideRequest):
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        now = utcnow_iso()
        new_status = "inbox" if row["status"] == "quarantined" else row["status"]
        conn.execute(
            """
            UPDATE emails SET
                status = ?,
                override_justification = ?,
                override_by = ?,
                override_at = ?
            WHERE id = ?
            """,
            (new_status, req.justification.strip(), req.reviewer_name.strip(), now, email_id),
        )
        add_audit_log(
            conn,
            email_id,
            "OVERRIDE_FALSE_FLAG",
            req.reviewer_name.strip(),
            {
                "justification": req.justification.strip(),
                "safety_score": row["safety_score"],
                "note": "Unlocked for human draft review; payment NOT auto-approved",
            },
        )
        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": row_to_email_dict(updated)}


@app.get("/api/vendors")
async def list_vendors():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM trusted_vendors ORDER BY id ASC").fetchall()
    return {"vendors": [dict(r) for r in rows]}


@app.post("/api/vendors")
async def create_vendor(req: VendorCreateRequest):
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO trusted_vendors (name, edb, iban, bank_name, expected_domain, notes)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (req.name.strip(), req.edb.strip(), req.iban.strip(), req.bank_name.strip(), req.expected_domain.strip(), req.notes.strip()),
        )
        add_audit_log(conn, None, "TRUSTED_VENDOR_ADDED", "admin", {"name": req.name, "iban": req.iban})
        row = conn.execute("SELECT * FROM trusted_vendors WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {"vendor": dict(row)}


@app.get("/api/blocklist")
async def list_blocklist():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM blocklist ORDER BY id DESC").fetchall()
    return {"blocklist": [dict(r) for r in rows]}


@app.get("/api/audit")
async def list_audit(limit: int = 100):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (min(limit, 500),)
        ).fetchall()
    return {
        "events": [
            {
                "id": r["id"],
                "email_id": r["email_id"],
                "action": r["action"],
                "actor": r["actor"],
                "details": json.loads(r["details_json"] or "{}"),
                "created_at": r["created_at"],
            }
            for r in rows
        ]
    }


@app.post("/api/feedback")
async def create_feedback(req: FeedbackCreateRequest):
    """Save user grade/flag on an AI security verdict for future phishing model training."""
    sender_name = req.sender_name
    sender_email = req.sender_email
    subject = req.subject
    body = req.body
    ai_score = req.ai_score
    ai_verdict = req.ai_verdict
    ai_flags = list(req.ai_flags)

    with get_conn() as conn:
        if req.email_id is not None:
            row = conn.execute("SELECT * FROM emails WHERE id = ?", (req.email_id,)).fetchone()
            if row:
                sender_name = sender_name or row["sender_name"]
                sender_email = sender_email or row["sender_email"]
                subject = subject or row["subject"]
                body = body or row["body"]
                ai_score = ai_score if ai_score is not None else row["safety_score"]
                ai_verdict = ai_verdict or row["safety_verdict"]
                if not ai_flags:
                    try:
                        ai_flags = json.loads(row["flags_json"] or "[]")
                    except Exception:
                        ai_flags = []

        now = utcnow_iso()
        cur = conn.execute(
            """
            INSERT INTO training_feedback (
                email_id, sender_name, sender_email, subject, body,
                ai_score, ai_verdict, ai_flags_json,
                user_label, user_score, user_note, reviewer, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                req.email_id,
                sender_name,
                sender_email,
                subject,
                body[:12000],
                ai_score,
                ai_verdict,
                json.dumps(ai_flags, ensure_ascii=False),
                req.user_label.strip(),
                req.user_score,
                req.user_note.strip()[:1000],
                req.reviewer.strip() or "user",
                now,
            ),
        )
        fb_id = cur.lastrowid
        add_audit_log(
            conn,
            req.email_id,
            "TRAINING_FEEDBACK_RECORDED",
            req.reviewer.strip() or "user",
            {"feedback_id": fb_id, "user_label": req.user_label.strip(), "user_score": req.user_score},
        )
        saved = conn.execute("SELECT * FROM training_feedback WHERE id = ?", (fb_id,)).fetchone()

    return {
        "feedback": {
            **dict(saved),
            "ai_flags": json.loads(saved["ai_flags_json"] or "[]"),
        }
    }


@app.get("/api/feedback")
async def list_feedback(limit: int = 200):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM training_feedback ORDER BY id DESC LIMIT ?", (min(limit, 1000),)
        ).fetchall()
    return {
        "feedback": [
            {
                "id": r["id"],
                "email_id": r["email_id"],
                "sender_name": r["sender_name"],
                "sender_email": r["sender_email"],
                "subject": r["subject"],
                "ai_score": r["ai_score"],
                "ai_verdict": r["ai_verdict"],
                "ai_flags": json.loads(r["ai_flags_json"] or "[]"),
                "user_label": r["user_label"],
                "user_score": r["user_score"],
                "user_note": r["user_note"],
                "reviewer": r["reviewer"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]
    }


@app.get("/api/feedback/export")
async def export_feedback(format: str = "jsonl"):
    """Admin raw training dataset export (JSONL for LLM fine-tuning, CSV, or JSON)."""
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM training_feedback ORDER BY id ASC").fetchall()

    records = [
        {
            "id": r["id"],
            "email_id": r["email_id"],
            "input": {
                "sender_name": r["sender_name"],
                "sender_email": r["sender_email"],
                "subject": r["subject"],
                "body": r["body"],
            },
            "ai_prediction": {
                "score": r["ai_score"],
                "verdict": r["ai_verdict"],
                "flags": json.loads(r["ai_flags_json"] or "[]"),
            },
            "human_label": {
                "label": r["user_label"],
                "corrected_score": r["user_score"],
                "note": r["user_note"],
                "reviewer": r["reviewer"],
                "created_at": r["created_at"],
            },
        }
        for r in rows
    ]

    fmt = format.lower().strip()
    if fmt == "csv":
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow([
            "id", "email_id", "sender_name", "sender_email", "subject", "body",
            "ai_score", "ai_verdict", "ai_flags", "user_label", "user_score", "user_note", "reviewer", "created_at",
        ])
        for rec in records:
            writer.writerow([
                rec["id"], rec["email_id"],
                rec["input"]["sender_name"], rec["input"]["sender_email"], rec["input"]["subject"], rec["input"]["body"],
                rec["ai_prediction"]["score"], rec["ai_prediction"]["verdict"], json.dumps(rec["ai_prediction"]["flags"], ensure_ascii=False),
                rec["human_label"]["label"], rec["human_label"]["corrected_score"], rec["human_label"]["note"],
                rec["human_label"]["reviewer"], rec["human_label"]["created_at"],
            ])
        return Response(
            content=out.getvalue(),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="vezilka-phishing-training-data.csv"'},
        )
    if fmt == "json":
        return Response(
            content=json.dumps(records, ensure_ascii=False, indent=2),
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="vezilka-phishing-training-data.json"'},
        )
    # Default: JSONL (one JSON object per line, ready for LLM fine-tuning)
    jsonl = "\n".join(json.dumps(rec, ensure_ascii=False) for rec in records) + ("\n" if records else "")
    return Response(
        content=jsonl,
        media_type="application/x-ndjson; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="vezilka-phishing-training-data.jsonl"'},
    )
