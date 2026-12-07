from __future__ import annotations

import re
from typing import Any

import httpx

from app.config import Settings
from app.services.outreach_template import OUTREACH_SUBJECT_DEFAULT

_last_error: str = ""
_last_ok: bool | None = None


def get_resend_health() -> dict[str, Any]:
    return {"ok": _last_ok, "last_error": _last_error, "configured": True}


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
        return str(error.get("message") or error.get("name") or error)[:400]
    return str(error)[:400]


def is_transient_resend_error(result: dict[str, Any]) -> bool:
    code = int(result.get("status_code") or 0)
    if code in {401, 403, 429, 500, 502, 503, 504}:
        return True
    err = format_resend_error(result.get("error")).lower()
    return any(x in err for x in ("api key", "unauthorized", "rate limit", "timeout", "missing"))


def _from_address(settings: Settings) -> str:
    raw = (settings.resend_from_email or "").strip()
    if not raw:
        return "Zuxxis <reply@zuxxis.in>"
    if "<" in raw:
        return raw
    return f"Zuxxis <{raw}>"


def _idempotency_key(message_id: str | None) -> str | None:
    if not message_id:
        return None
    # Resend wants a simple unique token (no angle brackets / spaces)
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", message_id).strip("-")
    return cleaned[:256] or None


async def probe_resend(settings: Settings) -> dict[str, Any]:
    if not settings.resend_api_key:
        _set_health(False, "RESEND_API_KEY missing")
        return {"ok": False, "error": "RESEND_API_KEY missing"}
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            # Lightweight authenticated call
            r = await client.get(
                "https://api.resend.com/domains",
                headers={"Authorization": f"Bearer {settings.resend_api_key.strip()}"},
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


def normalize_outreach_subject(subject: str) -> str:
    """Never send legacy template subjects (e.g. `{first_name}, quick idea for …`)."""
    s = (subject or "").strip()
    lower = s.lower()
    if (
        not s
        or "{" in s
        or "quick idea for" in lower
        or lower.startswith("there, quick")
    ):
        return OUTREACH_SUBJECT_DEFAULT
    return s


async def send_via_resend(
    settings: Settings,
    *,
    to: str,
    subject: str,
    text: str,
    html: str | None = None,
    message_id: str | None = None,
    reply_to: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    key = (settings.resend_api_key or "").strip()
    if not key:
        _set_health(False, "RESEND_API_KEY missing")
        return {"success": False, "error": "RESEND_API_KEY missing", "status_code": 0}

    safe_subject = normalize_outreach_subject(subject)
    payload: dict[str, Any] = {
        "from": _from_address(settings),
        "to": [to],
        "subject": safe_subject,
        "text": text,
    }
    if html:
        payload["html"] = html
    if attachments:
        payload["attachments"] = attachments
    rt = reply_to or settings.notify_email
    if rt:
        payload["reply_to"] = rt

    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }
    idem = _idempotency_key(message_id)
    if idem:
        headers["Idempotency-Key"] = idem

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
