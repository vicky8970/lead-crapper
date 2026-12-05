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
from app.services.resend_client import (
    format_resend_error,
    get_resend_health,
    is_transient_resend_error,
    probe_resend,
    send_via_resend,
)
from app.services.utils import (
    is_blocked_outreach_domain,
    is_role_or_department_inbox,
    sanitize_email,
    validate_email_str,
    validate_genuine_email,
)


def _first_name(contact_name: str) -> str:
    parts = (contact_name or "").strip().split()
    if not parts:
        return "there"
    # Skip generic titles mistaken as names
    if parts[0].lower() in {"mr", "mrs", "ms", "dr", "owner", "ceo", "founder"}:
        return parts[1] if len(parts) > 1 else "there"
    return parts[0]


def generate_outreach_email(
    contact_name: str = "",
    company_name: str = "",
    *,
    title: str = "",
    industry: str = "",
) -> str:
    """Outreach email template for Zuxxis services."""
    first = _first_name(contact_name)
    company = (company_name or "your company").strip() or "your company"

    return (
        f"Hi {first},\n\n"
        f"I'm Vicky from Zuxxis. We help businesses automate their operations, reduce manual work, "
        f"and build affordable technology solutions tailored to their specific needs.\n\n"
        f"We can help your business with:\n\n"
        f"Website Development: Professional, modern, and business-focused websites.\n"
        f"Mobile App Development: Custom Android and iOS applications.\n"
        f"Custom Software Development: Software designed around your unique business requirements.\n"
        f"CRM & ERP Systems: Manage customers, sales, employees, inventory, and daily operations.\n"
        f"Business Automation: Automate repetitive tasks, emails, follow-ups, and workflows.\n"
        f"AI Solutions: AI agents, chatbots, customer support, and intelligent business tools.\n\n"
        f"Whether you need a completely new solution or want to improve your existing systems, "
        f"we can build it according to your requirements and budget, at an affordable development cost.\n\n"
        f"Would you be open to a quick 10-minute conversation to explore how we could help {company}?\n\n"
        f"Best regards,\n\n"
        f"Vicky\n"
        f"Zuxxis\n"
        f"+91 8287149587 , +91 70558 54557\n"
        f"https://zuxxis.in\n"
    )


async def _record_campaign(
    db: Database,
    *,
    lead: dict[str, Any],
    email: str,
    message_id: str,
    subject: str,
    status: str,
    error: str = "",
) -> None:
    await db.execute(
        """
        INSERT OR IGNORE INTO email_campaigns
        (lead_id, lead_email, company_name, contact_name, message_id, subject, status, reply_snippet)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            lead.get("id"),
            email,
            lead.get("company_name"),
            lead.get("contact_name"),
            message_id,
            subject,
            status,
            (error or "")[:500],
        ],
    )


async def process_email_send_batch(
    db: Database,
    batch_size: int = 5,
    settings: Settings | None = None,
) -> int:
    """Auto-send to qualified unsent leads. Transient Resend errors leave leads queued."""
    settings = settings or get_settings()
    app_settings = await load_settings(db)
    if not app_settings.auto_email_send:
        return 0

    if not settings.resend_api_key:
        return 0

    # Re-queue historical provider failures (old code marked Resend 401 as failed forever)
    await db.execute(
        """
        DELETE FROM email_campaigns
        WHERE status IN ('failed', 'error')
           OR (status = 'skipped' AND lower(coalesce(subject, '')) = 'skipped')
        """
    )

    # One email per 5-minute tick by default (matches classic CF cron behavior).
    # Drain-queue can pass a larger batch_size.
    leads = await unsent_leads(
        db,
        limit=max(1, min(batch_size, 50)),
        min_need_score=settings.min_need_score,
    )
    sent = 0
    domain = (settings.resend_from_email or "reply@zuxxis.in").split("@")[-1]
    delay = max(60, min(int(app_settings.email_delay_seconds or 300), 900))

    for lead in leads:
        email = sanitize_email(lead.get("email") or "")
        if not email or not validate_email_str(email):
            continue
        local, _, edomain = email.partition("@")
        # Never burn domain reputation on .gov/.org or support/rfq inboxes
        if (
            is_blocked_outreach_domain(edomain)
            or is_role_or_department_inbox(local, edomain)
            or not validate_genuine_email(email)
        ):
            await _record_campaign(
                db,
                lead=lead,
                email=email or (lead.get("email") or ""),
                message_id=f"<lowvalue.{uuid.uuid4().hex}@{domain}>",
                subject="skipped",
                status="skipped",
                error="blocked_tld_or_role_or_non_person_email",
            )
            continue
        if await is_suppressed(db, email):
            await _record_campaign(
                db,
                lead=lead,
                email=email,
                message_id=f"<suppressed.{uuid.uuid4().hex}@{domain}>",
                subject="suppressed",
                status="suppressed",
            )
            continue

        conf = float(lead.get("email_confidence") or 0)
        status_v = (lead.get("verification_status") or "").lower()
        if status_v == "invalid":
            await _record_campaign(
                db,
                lead=lead,
                email=email,
                message_id=f"<invalid.{uuid.uuid4().hex}@{domain}>",
                subject="skipped",
                status="invalid_mailbox",
                error="verification_status=invalid",
            )
            continue

        if conf < settings.min_email_confidence and status_v not in {"valid", "risky"}:
            await _record_campaign(
                db,
                lead=lead,
                email=email,
                message_id=f"<lowconf.{uuid.uuid4().hex}@{domain}>",
                subject="skipped",
                status="skipped",
                error=f"email_confidence={conf} status={status_v or 'unverified'}",
            )
            continue

        first = _first_name(lead.get("contact_name") or "")
        subject = (
            settings.email_subject
            or "{first_name}, quick idea for {company_name}"
        ).replace(
            "{company_name}", lead.get("company_name") or "your company"
        ).replace("{first_name}", first)
        body = generate_outreach_email(
            lead.get("contact_name") or "",
            lead.get("company_name") or "",
            title=str(lead.get("title") or ""),
            industry=str(lead.get("industry") or ""),
        )
        msg_id = f"<lead.{lead.get('id')}.{int(time.time())}@{domain}>"
        result = await send_via_resend(
            settings,
            to=email,
            subject=subject,
            text=body,
            message_id=msg_id,
        )
        if result.get("success"):
            await _record_campaign(
                db,
                lead=lead,
                email=email,
                message_id=result.get("id") or msg_id,
                subject=subject,
                status="sent",
            )
            await db.execute(
                "UPDATE leads SET email_sent_at = ? WHERE id = ?",
                [datetime.now(timezone.utc).isoformat(), lead.get("id")],
            )
            sent += 1
            # Cron uses batch_size=1 (5 min between ticks). Manual drain spaces sends briefly.
            if sent < len(leads) and batch_size > 1:
                await asyncio.sleep(min(delay, 45))
            continue

        err = format_resend_error(result.get("error"))
        if is_transient_resend_error(result):
            # Leave lead in queue for the next cron tick / key fix
            continue

        await _record_campaign(
            db,
            lead=lead,
            email=email,
            message_id=msg_id,
            subject=subject,
            status="failed",
            error=err,
        )
    return sent


async def manually_send_to_lead(db: Database, lead_email: str, settings: Settings | None = None) -> dict[str, Any]:
    settings = settings or get_settings()
    email = lead_email.strip().lower()
    row = await db.fetch_one("SELECT * FROM leads WHERE lower(email) = ?", [email])
    if not row:
        return {"success": False, "error": "Lead not found"}
    existing = await db.fetch_one(
        "SELECT id FROM email_campaigns WHERE lead_email = ? AND status = 'sent'",
        [email],
    )
    if existing:
        return {"success": False, "error": "Already sent"}
    if await is_suppressed(db, email):
        return {"success": False, "error": "Email is suppressed"}

    # Clear prior non-sent campaign rows so insert works and lead is not blocked
    await db.execute(
        "DELETE FROM email_campaigns WHERE lead_email = ? AND status != 'sent'",
        [email],
    )

    domain = (settings.resend_from_email or "reply@zuxxis.in").split("@")[-1]
    first = _first_name(row.get("contact_name") or "")
    subject = (
        settings.email_subject or "{first_name}, quick idea for {company_name}"
    ).replace("{company_name}", row.get("company_name") or "your company").replace(
        "{first_name}", first
    )
    body = generate_outreach_email(
        row.get("contact_name") or "",
        row.get("company_name") or "",
        industry=str(row.get("industry") or ""),
    )
    msg_id = f"<manual.{row.get('id')}.{int(time.time())}@{domain}>"
    result = await send_via_resend(settings, to=email, subject=subject, text=body, message_id=msg_id)
    if not result.get("success"):
        return {
            "success": False,
            "status": "failed",
            "error": format_resend_error(result.get("error")),
            "result": result,
        }

    await _record_campaign(
        db,
        lead=row,
        email=email,
        message_id=result.get("id") or msg_id,
        subject=subject,
        status="sent",
    )
    await db.execute(
        "UPDATE leads SET email_sent_at = ? WHERE id = ?",
        [datetime.now(timezone.utc).isoformat(), row.get("id")],
    )
    return {"success": True, "status": "sent", "result": result}


async def get_agent_status(db: Database, settings: Settings | None = None) -> dict[str, Any]:
    settings = settings or get_settings()
    app_settings = await load_settings(db)
    pending = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE email IS NOT NULL AND email != ''
          AND need_score >= ?
          AND email NOT IN (
            SELECT lead_email FROM email_campaigns
            WHERE status IN ('sent', 'suppressed', 'invalid_mailbox', 'skipped', 'failed')
          )
        """,
        [settings.min_need_score],
    )
    sent = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM email_campaigns WHERE status = 'sent'"
    )
    failed = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM email_campaigns WHERE status NOT IN ('sent', 'skipped', 'suppressed')"
    )
    replies = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM email_campaigns WHERE reply_detected_at IS NOT NULL AND reply_detected_at != ''"
    )
    health = get_resend_health()
    if health.get("ok") is None and settings.resend_api_key:
        probe = await probe_resend(settings)
        health = {"ok": probe.get("ok"), "last_error": probe.get("error") or "", "configured": True}
    elif not settings.resend_api_key:
        health = {"ok": False, "last_error": "RESEND_API_KEY missing", "configured": False}

    queue_n = int((pending or {}).get("c", 0) or 0)
    sent_n = int((sent or {}).get("c", 0) or 0)
    reply_n = int((replies or {}).get("c", 0) or 0)

    message = (
        f"Auto email ready. Queue={queue_n}. Sends 1 email every "
        f"{app_settings.email_delay_seconds}s when enabled."
    )
    if not health.get("ok"):
        message = (
            "Resend not ready: "
            f"{health.get('last_error') or 'invalid or missing API key'}. "
            "Update RESEND_API_KEY on Render, then call /api/email/drain-queue."
        )

    return {
        "auto_email_send": app_settings.auto_email_send,
        "paused": not app_settings.auto_email_send,
        "queue_pending": queue_n,
        # Aliases expected by the SPA
        "queue_size": queue_n,
        "sent_total": sent_n,
        "total_sent": sent_n,
        "sent_count": sent_n,
        "total_replies": reply_n,
        "replies_count": reply_n,
        "failed_or_skipped": (failed or {}).get("c", 0),
        "email_delay_seconds": app_settings.email_delay_seconds,
        "min_need_score": settings.min_need_score,
        "min_email_confidence": settings.min_email_confidence,
        "resend_configured": bool(settings.resend_api_key),
        "resend_ok": health.get("ok"),
        "resend_error": health.get("last_error") or "",
        "imap_configured": False,
        "live_replies": [],
        "message": message,
    }


async def list_campaigns(db: Database, limit: int = 100) -> list[dict[str, Any]]:
    return await get_campaigns(db, limit)


async def list_new_replies(db: Database) -> list[dict[str, Any]]:
    return await get_new_replies(db)
