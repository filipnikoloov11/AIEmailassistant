import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Optional

from backend.config import DB_PATH


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@contextmanager
def get_conn():
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS trusted_vendors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                edb TEXT NOT NULL,
                iban TEXT NOT NULL,
                bank_name TEXT DEFAULT '',
                expected_domain TEXT DEFAULT '',
                notes TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS blocklist (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                entry_type TEXT NOT NULL,
                value TEXT NOT NULL,
                reason TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(entry_type, value)
            );

            CREATE TABLE IF NOT EXISTS emails (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sender_name TEXT NOT NULL,
                sender_email TEXT NOT NULL,
                subject TEXT NOT NULL,
                body TEXT NOT NULL,
                received_at TEXT NOT NULL,
                attachment_filename TEXT DEFAULT '',
                attachment_path TEXT DEFAULT '',
                attachment_mime TEXT DEFAULT 'image/png',
                status TEXT NOT NULL DEFAULT 'inbox',
                prev_status TEXT DEFAULT 'inbox',
                ocr_model_used TEXT DEFAULT '',
                ocr_text TEXT DEFAULT '',
                extracted_json TEXT DEFAULT '{}',
                safety_score INTEGER DEFAULT 5,
                safety_verdict TEXT DEFAULT 'Review Warning',
                flags_json TEXT DEFAULT '[]',
                deterministic_flags_json TEXT DEFAULT '[]',
                ner_entities_json TEXT DEFAULT '[]',
                override_justification TEXT DEFAULT '',
                override_by TEXT DEFAULT '',
                override_at TEXT DEFAULT '',
                signed_by_name TEXT DEFAULT '',
                signed_by_role TEXT DEFAULT '',
                signed_at TEXT DEFAULT '',
                processed_at TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS audit_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email_id INTEGER,
                action TEXT NOT NULL,
                actor TEXT NOT NULL,
                details_json TEXT DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS training_feedback (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email_id INTEGER,
                sender_name TEXT DEFAULT '',
                sender_email TEXT DEFAULT '',
                subject TEXT DEFAULT '',
                body TEXT DEFAULT '',
                ai_score INTEGER,
                ai_verdict TEXT DEFAULT '',
                ai_flags_json TEXT DEFAULT '[]',
                user_label TEXT NOT NULL,
                user_score INTEGER,
                user_note TEXT DEFAULT '',
                reviewer TEXT DEFAULT 'user',
                created_at TEXT NOT NULL
            );
            """
        )


def add_audit_log(
    conn: sqlite3.Connection,
    email_id: Optional[int],
    action: str,
    actor: str,
    details: dict[str, Any],
) -> None:
    conn.execute(
        """
        INSERT INTO audit_log (email_id, action, actor, details_json, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (email_id, action, actor, json.dumps(details, ensure_ascii=False), utcnow_iso()),
    )


def row_to_email_dict(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    for k in ("extracted_json", "flags_json", "deterministic_flags_json", "ner_entities_json"):
        raw = d.pop(k, None)
        out_key = k.replace("_json", "")
        try:
            d[out_key] = json.loads(raw) if raw else ({} if "extracted" in k else [])
        except Exception:
            d[out_key] = {} if "extracted" in k else []
    return d
