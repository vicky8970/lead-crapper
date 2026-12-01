from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings


async def send_via_resend(
    settings: Settings,
    *,
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
    message_id: str | None = None,
    reply_to: str | None = None,
) -> dict[str, Any]:
    if not settings.resend_api_key:
        return {"success": False, "error": "RESEND_API_KEY missing"}

    payload: dict[str, Any] = {
        "from": settings.resend_from_email,
        "to": [to],
        "subject": subject,
        "text": text,
    }
    if html:
        payload["html"] = html
    if reply_to or settings.notify_email:
        payload["reply_to"] = reply_to or settings.notify_email
    headers = {
        "Authorization": f"Bearer {settings.resend_api_key}",
        "Content-Type": "application/json",
    }
    if message_id:
        headers["Idempotency-Key"] = message_id

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            r = await client.post("https://api.resend.com/emails", headers=headers, json=payload)
            data = r.json() if r.content else {}
            if r.status_code >= 400:
                return {"success": False, "error": data, "status_code": r.status_code}
            return {"success": True, "id": data.get("id"), "raw": data}
    except Exception as e:
        return {"success": False, "error": str(e)}


async def send_consultation_notification(
    settings: Settings, *, name: str, whatsapp: str
) -> dict[str, Any]:
    if not settings.notify_email:
        return {"success": False, "error": "NOTIFY_EMAIL missing"}
    return await send_via_resend(
        settings,
        to=settings.notify_email,
        subject=f"New consultation: {name}",
        text=f"Name: {name}\nWhatsApp: {whatsapp}",
    )
