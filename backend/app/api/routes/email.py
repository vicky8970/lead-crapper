from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import rate_limit, require_api_key
from app.config import get_settings
from app.db import get_db
from app.db.repository import add_suppression, load_settings, save_settings
from app.models.schemas import DrainQueueIn, ResendQueueIn, SendNowIn, TestSendIn
from app.services.email_agent import (
    get_agent_status,
    list_campaigns,
    list_new_replies,
    manually_send_to_lead,
    process_email_send_batch,
    queue_resend_batch,
)
from app.services.outreach_template import OUTREACH_SUBJECT_DEFAULT, build_outreach_message
from app.services.resend_client import send_via_resend
from app.services.utils import sanitize_string, validate_email_str

router = APIRouter(tags=["email"])


@router.get("/api/email/status")
async def email_status(_: None = Depends(rate_limit)):
    db = await get_db()
    return await get_agent_status(db, get_settings())


@router.get("/api/email/campaigns")
async def email_campaigns(limit: int = Query(default=100, ge=1, le=500), _: None = Depends(rate_limit)):
    db = await get_db()
    return {"campaigns": await list_campaigns(db, limit)}


@router.get("/api/email/replies/new")
async def email_replies(_: None = Depends(rate_limit)):
    db = await get_db()
    return await list_new_replies(db)


@router.post("/api/email/send-now")
async def email_send_now(body: SendNowIn, _: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    email = sanitize_string(body.lead_email, 150)
    if not email or not validate_email_str(email):
        return {"error": "Valid lead_email format is required"}
    db = await get_db()
    return await manually_send_to_lead(db, email)


@router.post("/api/email/queue-resend")
async def email_queue_resend(
    body: ResendQueueIn,
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    """Queue oldest previously-sent leads; worker resends 1 every 5 minutes."""
    db = await get_db()
    batch = max(1, min(body.batch_size, 90))
    return await queue_resend_batch(db, batch_size=batch)


@router.post("/api/email/test-send")
async def email_test_send(body: TestSendIn, _: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    settings = get_settings()
    target = sanitize_string(body.to or settings.notify_email, 150)
    if not target or not validate_email_str(target):
        return {"error": "Valid recipient email is required"}
    outreach = build_outreach_message(body.contact_name or "", body.company_name or "", settings)
    subject = OUTREACH_SUBJECT_DEFAULT
    result = await send_via_resend(
        settings,
        to=target,
        subject=subject,
        text=outreach["text"],
    )
    return {
        "success": result.get("success"),
        "recipient": target,
        "subject": subject,
        "message": f"Test email sent successfully to {target}"
        if result.get("success")
        else "Failed to send email",
        "result": result,
    }


@router.post("/api/email/pause")
async def email_pause(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    settings.auto_email_send = False
    await save_settings(db, settings)
    return {"status": "paused"}


@router.post("/api/email/resume")
async def email_resume(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    settings.auto_email_send = True
    await save_settings(db, settings)
    return {
        "status": "resumed",
        "message": "Auto email send enabled. Worker will process batches every 5 minutes.",
    }


@router.post("/api/email/drain-queue")
async def email_drain(request: Request, _: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    if not settings.auto_email_send:
        return {"error": "Auto email send is disabled. Enable it first via /api/email/resume"}
    try:
        body = DrainQueueIn(**(await request.json()))
    except Exception:
        body = DrainQueueIn()
    batch = max(1, min(body.batch_size, 50))
    sent = await process_email_send_batch(db, batch, get_settings())
    status = await get_agent_status(db, get_settings())
    return {
        "status": "drained",
        "sent": sent,
        "message": (
            f"Sent {sent} email(s)."
            if sent
            else status.get("message") or "No emails sent from this drain."
        ),
        "batch_size": batch,
        "agent": status,
    }


@router.api_route("/api/email/cleanup", methods=["GET", "POST"])
async def email_cleanup(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    update_res = await db.execute(
        """
        UPDATE leads
        SET email = NULL
        WHERE email IN (
            SELECT lead_email FROM email_campaigns
            WHERE status IN ('invalid_mailbox', 'invalid_domain', 'failed')
        )
        """
    )
    delete_res = await db.execute(
        """
        DELETE FROM email_campaigns
        WHERE status IN ('invalid_mailbox', 'invalid_domain', 'failed')
        """
    )
    return {
        "status": "success",
        "purged_campaign_rows": delete_res.get("changes", 0),
        "cleared_leads": update_res.get("changes", 0),
        "message": "Successfully cleaned invalid/failed email campaign rows.",
    }


@router.post("/api/email/unsubscribe")
async def unsubscribe(request: Request, _: None = Depends(rate_limit)):
    try:
        body = await request.json()
    except Exception:
        body = {}
    email = sanitize_string(str(body.get("email") or ""), 150).lower()
    if not email or not validate_email_str(email):
        return {"status": "error", "message": "Valid email required"}
    db = await get_db()
    await add_suppression(db, email, reason="unsubscribe")
    return {"status": "success", "message": f"{email} added to suppression list"}
