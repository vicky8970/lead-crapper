from __future__ import annotations

import json
import re
from typing import Any

import httpx

from app.config import Settings


_LAST_GEMINI_ERROR = ""


def get_last_gemini_error() -> str:
    return _LAST_GEMINI_ERROR


async def discover_leads_with_gemini(
    prompt: str,
    settings: Settings,
    *,
    limit: int = 15,
) -> list[dict[str, Any]]:
    global _LAST_GEMINI_ERROR
    _LAST_GEMINI_ERROR = ""
    if not settings.gemini_api_key:
        _LAST_GEMINI_ERROR = "GEMINI_API_KEY missing"
        return []

    system = (
        "Return ONLY a JSON array of REAL existing SMB / private businesses (not invented). "
        "Exclude government (.gov), nonprofit (.org), schools (.edu), and agencies. "
        "Each business MUST include a real public website URL if known. "
        "Do NOT invent emails, phone numbers, or LinkedIn URLs. "
        "If unknown, leave email/phone/linkedin as empty strings. "
        "Prefer owner/founder contacts and businesses that need a website developer, "
        "website redesign, AI automation, CRM/ERP, or custom software. "
        "Never suggest role inboxes like info@, support@, rfq@, queries@. "
        "Keys: company_name, contact_name, email, phone, website, address, linkedin, reason_needed. "
        "No markdown."
    )
    body = {
        "contents": [
            {
                "parts": [
                    {
                        "text": f"{system}\n\nUser request (global-first): {prompt}\nMax items: {limit}"
                    }
                ]
            }
        ],
        "generationConfig": {"temperature": 0.2},
    }
    # Prefer current flash models; fall back if one is unavailable.
    models = (
        "gemini-3.1-flash-lite",
        "gemini-3-flash-preview",
        "gemini-flash-lite-latest",
        "gemini-flash-latest",
        "gemini-3.8-flash",
    )
    try:
        async with httpx.AsyncClient(timeout=45.0) as client:
            last_status = None
            last_text = ""
            for model in models:
                url = (
                    "https://generativelanguage.googleapis.com/v1beta/models/"
                    f"{model}:generateContent?key={settings.gemini_api_key}"
                )
                r = await client.post(url, json=body)
                last_status, last_text = r.status_code, r.text[:220]
                if r.status_code != 200:
                    continue
                data = r.json()
                text = (
                    data.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                )
                parsed = _parse_json_array(text)
                if parsed:
                    return parsed
            _LAST_GEMINI_ERROR = f"Gemini HTTP {last_status}: {last_text}"
            return []
    except Exception as exc:
        _LAST_GEMINI_ERROR = str(exc)[:160]
        return []


def _parse_json_array(text: str) -> list[dict[str, Any]]:
    text = (text or "").strip()
    if not text:
        return []
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
    if fence:
        text = fence.group(1).strip()
    try:
        data = json.loads(text)
        if isinstance(data, list):
            return [d for d in data if isinstance(d, dict)]
    except Exception:
        pass
    # Attempt to extract array substring
    start, end = text.find("["), text.rfind("]")
    if start >= 0 and end > start:
        try:
            data = json.loads(text[start : end + 1])
            if isinstance(data, list):
                return [d for d in data if isinstance(d, dict)]
        except Exception:
            return []
    return []
