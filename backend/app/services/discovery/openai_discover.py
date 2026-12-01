from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings
from app.services.discovery.gemini import _parse_json_array

_LAST_OPENAI_ERROR = ""


def get_last_openai_error() -> str:
    return _LAST_OPENAI_ERROR


async def discover_leads_with_openai(
    prompt: str,
    settings: Settings,
    *,
    limit: int = 15,
) -> list[dict[str, Any]]:
    global _LAST_OPENAI_ERROR
    _LAST_OPENAI_ERROR = ""
    if not settings.openai_api_key:
        _LAST_OPENAI_ERROR = "OPENAI_API_KEY missing"
        return []

    system = (
        "Return ONLY a JSON array of REAL existing SMB businesses (not invented). "
        "Each business SHOULD include a real public website URL. "
        "Do NOT invent emails, phone numbers, or LinkedIn URLs — use empty string if unknown. "
        "Prefer businesses that may need website redesign, AI automation, CRM/ERP, or custom software. "
        "Keys: company_name, contact_name, email, phone, website, address, linkedin, reason_needed. "
        "No markdown."
    )
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            r = await client.post(
                "https://api.openai.com/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {settings.openai_api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": "gpt-4o-mini",
                    "temperature": 0.2,
                    "messages": [
                        {"role": "system", "content": system},
                        {
                            "role": "user",
                            "content": f"Find up to {limit} businesses for: {prompt}",
                        },
                    ],
                },
            )
            if r.status_code != 200:
                _LAST_OPENAI_ERROR = f"OpenAI HTTP {r.status_code}: {r.text[:200]}"
                return []
            text = (
                (((r.json() or {}).get("choices") or [{}])[0].get("message") or {}).get(
                    "content"
                )
                or ""
            )
            parsed = _parse_json_array(text)
            if not parsed:
                _LAST_OPENAI_ERROR = "OpenAI returned no parseable JSON leads"
            return parsed
    except Exception as exc:
        _LAST_OPENAI_ERROR = str(exc)[:160]
        return []
