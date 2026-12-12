import json
import logging
import re
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import INVOICES_DIR, QWEN_MODEL
from backend.db import add_audit_log, get_conn, init_db, row_to_email_dict, utcnow_iso
from backend.llm_queue import llm_queue, verify_models
from backend.pipeline import analyze_email_live, run_deterministic_checks, verdict_from_score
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
    allow_origin_regex=r".*",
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
    items: list[BatchScoreItem]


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
    """Fast inbox-list scoring for browser extension overlay badges (1/10 - 10/10)."""
    results = []
    with get_conn() as conn:
        db_emails = [row_to_email_dict(r) for r in conn.execute("SELECT * FROM emails").fetchall()]
        vendors = [dict(r) for r in conn.execute("SELECT * FROM trusted_vendors").fetchall()]
        blocklist = [dict(r) for r in conn.execute("SELECT * FROM blocklist").fetchall()]

    bl_senders = {b["value"].lower() for b in blocklist if b["entry_type"] == "sender"}
    trusted_domains = {(v["expected_domain"] or "").lower(): v["name"] for v in vendors if v.get("expected_domain")}
    trusted_names = [v["name"].lower() for v in vendors]

    URGENT_KW = ("итно", "блокирана", "исклучување", "присилна", "казн", "urgent", "immediately", "промена на жиро", "резервна", "денес до")
    PHISH_TLD = (".xyz", ".info", ".top", ".click", ".ru", "-naplata.com", "-gov-mk.")

    for item in req.items:
        subj_l = item.subject.lower().strip()
        s_email_l = item.sender_email.lower().strip()
        s_name_l = item.sender_name.lower().strip()
        text_l = f"{s_name_l} {s_email_l} {subj_l} {item.snippet.lower()}"

        # 1. Exact/near match in already-analyzed DB emails
        matched = None
        for e in db_emails:
            if (
                (subj_l and e["subject"].lower().strip() == subj_l)
                or (s_email_l and subj_l and e["sender_email"].lower() == s_email_l and subj_l[:25] in e["subject"].lower())
            ):
                matched = e
                break

        if matched:
            flags = matched.get("flags") or []
            results.append({
                "score": matched["safety_score"],
                "verdict": matched["safety_verdict"],
                "reason": flags[0] if flags else "Доверлив добавувач · Потврдена фактура",
            })
            continue

        # 2. Fast deterministic + heuristic scoring for arbitrary Gmail/Outlook inbox rows
        score = 7
        reasons = []
        domain = s_email_l.split("@")[-1] if "@" in s_email_l else ""

        if s_email_l and s_email_l in bl_senders:
            score = 1
            reasons.append("Испраќачот е на локалната црна листа (блокиран)")
        if any(bad in s_email_l or bad in text_l for bad in PHISH_TLD):
            score = min(score, 2)
            reasons.append("Сомнителен/лажен домен на испраќачот")
        if any(kw in text_l for kw in URGENT_KW):
            score = min(score, 3)
            reasons.append("Притисок за итно плаќање / промена на сметка")
        if domain and domain in trusted_domains:
            if score >= 7:
                score = 9
                reasons.append(f"Доверлив добавувач ({trusted_domains[domain]})")
        elif any(n.split()[0] in s_name_l for n in trusted_names if n) and domain and domain not in trusted_domains:
            score = min(score, 2)
            reasons.append(f"Лажно претставување на доверлив добавувач од неофицијален домен ({domain})")
        elif not reasons:
            score = 8
            reasons.append("Нема детектирани индикатори за измама")

        results.append({
            "score": score,
            "verdict": verdict_from_score(score),
            "reason": reasons[0],
        })

    return {"results": results}


@app.post("/api/emails/quick-check")
async def quick_check_email(req: QuickCheckRequest):
    """Instant check for the browser extension:
    - If this email (sender_email + subject) is already analyzed in DB, return it immediately.
    - Otherwise run live qwen4-N + deterministic checks, store it, and return the verdict.
    """
    s_email = req.sender_email.strip()
    subj = req.subject.strip()
    if not s_email and not subj and not req.body.strip():
        raise HTTPException(status_code=400, detail="No email content detected on this tab")

    with get_conn() as conn:
        existing = conn.execute(
            """
            SELECT * FROM emails
            WHERE LOWER(sender_email) = LOWER(?) AND LOWER(subject) = LOWER(?)
            ORDER BY id DESC LIMIT 1
            """,
            (s_email, subj),
        ).fetchone()
        if existing:
            return {"email": row_to_email_dict(existing), "cached": True}

    try:
        analysis = await analyze_email_live(
            email_id=None,
            sender_name=req.sender_name or s_email or "Непознат испраќач",
            sender_email=s_email or "unknown@unknown.local",
            subject=subj or "(Без наслов)",
            body=req.body,
            attachment_path=None,
            run_ner=True,
        )
    except Exception as exc:
        logger.exception("Quick-check AI pipeline failed")
        raise HTTPException(status_code=502, detail=f"AI pipeline error: {exc}")

    now = utcnow_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO emails (
                sender_name, sender_email, subject, body, received_at,
                status, prev_status, ocr_model_used, ocr_text, extracted_json,
                safety_score, safety_verdict, flags_json, deterministic_flags_json,
                ner_entities_json, processed_at
            ) VALUES (?, ?, ?, ?, ?, 'inbox', 'inbox', 'extension-quick-check', '', ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                req.sender_name or s_email or "Непознат испраќач",
                s_email or "unknown@unknown.local",
                subj or "(Без наслов)",
                req.body,
                now,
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
            "EXTENSION_AUTO_CHECK",
            "browser-extension",
            {"safety_score": analysis["safety_score"], "verdict": analysis["safety_verdict"]},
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
        conn.execute(
            "INSERT OR IGNORE INTO blocklist (entry_type, value, reason, created_at) VALUES ('sender', ?, ?, ?)",
            (row["sender_email"], req.reason, now),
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
