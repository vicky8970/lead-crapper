from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings

_last_error: str = ""
_last_ok: bool | None = None


def get_resend_health() -> dict[str, Any]:
    return {
        "configured": bool(_last_ok is not None or True),
        "ok": _last_ok,
        "last_error": _last_error,
    }


def _set_health(ok: bool, error: str = "") -> None:
    global _last_ok, _last_error
    _last_ok = ok
    _last_error = error


def format_resend_error(error: Any) -> str:
    if error is None:
        return "unknown error"
    if isinstance(error, str):
        return error[:400]
    if isinstance(error, dict):
        msg = error.get("message") or error.get("name") or error.get("error")
        if msg:
            return str(msg)[:400]
        return str(error)[:400]
    return str(error)[:400]


def is_transient_resend_error(result: dict[str, Any]) -> bool:
    """Auth / rate-limit / network failures should leave the lead in queue."""
    code = int(result.get("status_code") or 0)
    if code in {401, 403, 429, 500, 502, 503, 504}:
        return True
    err = format_resend_error(result.get("error")).lower()
    return any(
        x in err
        for x in (
            "api key is invalid",
            "unauthorized",
            "missing",
            "rate limit",
            "timeout",
            "temporarily",
        )
    )


async def probe_resend(settings: Settings) -> dict[str, Any]:
    """Validate RESEND_API_KEY without sending mail (domains list)."""
    if not settings.resend_api_key:
        _set_health(False, "RESEND_API_KEY missing")
        return {"ok": False, "error": "RESEND_API_KEY missing"}
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            r = await client.get(
                "https://api.resend.com/domains",
                headers={"Authorization": f"Bearer {settings.resend_api_key}"},
            )
            data = r.json() if r.content else {}
            if r.status_code >= 400:
                err = format_resend_error(data)
                _set_health(False, err)
                return {"ok": False, "status_code": r.status_code, "error": err}
            _set_health(True, "")
            return {"ok": True, "domains": data.get("data") or []}
    except Exception as e:  # noqa: BLE001
        _set_health(False, str(e))
        return {"ok": False, "error": str(e)}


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
        _set_health(False, "RESEND_API_KEY missing")
        return {"success": False, "error": "RESEND_API_KEY missing", "status_code": 0}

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
        # Resend Idempotency-Key max length is 256; keep stable per lead attempt window
        headers["Idempotency-Key"] = message_id[:256]

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            r = await client.post("https://api.resend.com/emails", headers=headers, json=payload)
            data = r.json() if r.content else {}
            if r.status_code >= 400:
                err = format_resend_error(data)
                _set_health(False, err)
                return {"success": False, "error": err, "status_code": r.status_code, "raw": data}
            _set_health(True, "")
            return {"success": True, "id": data.get("id"), "raw": data}
    except Exception as e:  # noqa: BLE001
        _set_health(False, str(e))
        return {"success": False, "error": str(e), "status_code": 0}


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
