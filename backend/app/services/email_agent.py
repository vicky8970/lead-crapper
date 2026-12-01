from __future__ import annotations

import asyncio
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from app.config import Settings, get_settings
from app.db.base import Database
from app.db.repository import (
    get_campaigns,
    get_new_replies,
    is_suppressed,
    load_settings,
    unsent_leads,
)
from app.services.resend_client import send_via_resend
from app.services.utils import validate_email_str


def generate_outreach_email(contact_name: str = "", company_name: str = "") -> str:
    contact = (contact_name or "there").strip() or "there"
    company = (company_name or "your company").strip() or "your company"
    return (
        f"Hi {contact},\n\n"
        f"I came across {company} and noticed an opportunity to improve your digital setup — "
        f"whether that's a modern website, AI automation, CRM/ERP, or a custom software build.\n\n"
        f"We help businesses ship practical web apps, AI agents, and automation that cut manual work "
        f"and create clearer customer journeys.\n\n"
        f"If useful, I can share a short tailored proposal for {company} — no obligation.\n\n"
        f"Best regards,\n"
        f"Zuxxis Team\n"
        f"https://zuxxis.in\n"
    )


async def process_email_send_batch(
    db: Database,
    batch_size: int = 5,
    settings: Settings | None = None,
) -> int:
    """Same behavior as TS cron: auto-send to qualified unsent leads."""
    settings = settings or get_settings()
    app_settings = await load_settings(db)
    if not app_settings.auto_email_send:
        return 0

    leads = await unsent_leads(db, limit=max(1, min(batch_size, 50)))
    sent = 0
    domain = (settings.resend_from_email or "reply@zuxxis.in").split("@")[-1]

    for lead in leads:
        email = (lead.get("email") or "").strip().lower()
        if not email or not validate_email_str(email):
            continue
        if await is_suppressed(db, email):
            await db.execute(
                """
                INSERT OR IGNORE INTO email_campaigns
                (lead_id, lead_email, company_name, contact_name, message_id, subject, status)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    lead.get("id"),
                    email,
                    lead.get("company_name"),
                    lead.get("contact_name"),
                    f"<suppressed.{uuid.uuid4().hex}@{domain}>",
                    "suppressed",
                    "suppressed",
                ],
            )
            continue

        conf = float(lead.get("email_confidence") or 0)
        status_v = (lead.get("verification_status") or "").lower()
        if status_v == "invalid" or conf < settings.min_email_confidence:
            await db.execute(
                """
                INSERT OR IGNORE INTO email_campaigns
                (lead_id, lead_email, company_name, contact_name, message_id, subject, status)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    lead.get("id"),
                    email,
                    lead.get("company_name"),
                    lead.get("contact_name"),
                    f"<invalid.{uuid.uuid4().hex}@{domain}>",
                    "skipped",
                    "invalid_mailbox" if status_v == "invalid" else "failed",
                ],
            )
            continue

        subject = (settings.email_subject or "Quick Question for {company_name}").replace(
            "{company_name}", lead.get("company_name") or "your company"
        )
        body = generate_outreach_email(
            lead.get("contact_name") or "",
            lead.get("company_name") or "",
        )
        msg_id = f"<lead.{lead.get('id')}.{int(time.time())}@{domain}>"
        result = await send_via_resend(
            settings,
            to=email,
            subject=subject,
            text=body,
            message_id=msg_id,
        )
        status = "sent" if result.get("success") else "failed"
        await db.execute(
            """
            INSERT OR IGNORE INTO email_campaigns
            (lead_id, lead_email, company_name, contact_name, message_id, subject, status)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                lead.get("id"),
                email,
                lead.get("company_name"),
                lead.get("contact_name"),
                result.get("id") or msg_id,
                subject,
                status,
            ],
        )
        if status == "sent":
            await db.execute(
                "UPDATE leads SET email_sent_at = ? WHERE id = ?",
                [datetime.now(timezone.utc).isoformat(), lead.get("id")],
            )
            sent += 1
            await asyncio.sleep(max(1, min(app_settings.email_delay_seconds, 5)))
    return sent


async def manually_send_to_lead(db: Database, lead_email: str, settings: Settings | None = None) -> dict[str, Any]:
    settings = settings or get_settings()
    email = lead_email.strip().lower()
    row = await db.fetch_one("SELECT * FROM leads WHERE lower(email) = ?", [email])
    if not row:
        return {"success": False, "error": "Lead not found"}
    # temporarily process single
    # mark not already sent by deleting failed? keep simple: try send if no successful campaign
    existing = await db.fetch_one(
        "SELECT id FROM email_campaigns WHERE lead_email = ? AND status = 'sent'",
        [email],
    )
    if existing:
        return {"success": False, "error": "Already sent"}
    if await is_suppressed(db, email):
        return {"success": False, "error": "Email is suppressed"}

    domain = (settings.resend_from_email or "reply@zuxxis.in").split("@")[-1]
    subject = (settings.email_subject or "Quick Question for {company_name}").replace(
        "{company_name}", row.get("company_name") or "your company"
    )
    body = generate_outreach_email(row.get("contact_name") or "", row.get("company_name") or "")
    msg_id = f"<manual.{row.get('id')}.{int(time.time())}@{domain}>"
    result = await send_via_resend(settings, to=email, subject=subject, text=body, message_id=msg_id)
    status = "sent" if result.get("success") else "failed"
    await db.execute(
        """
        INSERT OR IGNORE INTO email_campaigns
        (lead_id, lead_email, company_name, contact_name, message_id, subject, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        [row.get("id"), email, row.get("company_name"), row.get("contact_name"), result.get("id") or msg_id, subject, status],
    )
    if status == "sent":
        await db.execute(
            "UPDATE leads SET email_sent_at = ? WHERE id = ?",
            [datetime.now(timezone.utc).isoformat(), row.get("id")],
        )
    return {"success": status == "sent", "status": status, "result": result}


async def get_agent_status(db: Database) -> dict[str, Any]:
    settings = await load_settings(db)
    pending = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE email IS NOT NULL AND email != ''
          AND email NOT IN (SELECT lead_email FROM email_campaigns)
          AND need_score >= 40
        """
    )
    sent = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM email_campaigns WHERE status = 'sent'"
    )
    failed = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM email_campaigns WHERE status != 'sent'"
    )
    return {
        "auto_email_send": settings.auto_email_send,
        "paused": not settings.auto_email_send,
        "queue_pending": (pending or {}).get("c", 0),
        "sent_total": (sent or {}).get("c", 0),
        "failed_or_skipped": (failed or {}).get("c", 0),
        "email_delay_seconds": settings.email_delay_seconds,
        "imap_configured": False,
        "live_replies": [],
        "message": "Auto email agent ready (Resend). Cron sends batches every 5 minutes when enabled.",
    }


async def list_campaigns(db: Database, limit: int = 100) -> list[dict[str, Any]]:
    return await get_campaigns(db, limit)


async def list_new_replies(db: Database) -> list[dict[str, Any]]:
    return await get_new_replies(db)
