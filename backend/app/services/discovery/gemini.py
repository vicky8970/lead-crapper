from __future__ import annotations

import json
import re
from typing import Any

import httpx

from app.config import Settings


async def discover_leads_with_gemini(
    prompt: str,
    settings: Settings,
    *,
    limit: int = 15,
) -> list[dict[str, Any]]:
    if not settings.gemini_api_key:
        return []

    system = (
        "Return ONLY a JSON array of SMB businesses that likely need website, "
        "AI automation, CRM/ERP, mobile, or custom software development. "
        "Prefer companies with outdated/missing websites or public hiring/RFP signals. "
        "Each object keys: company_name, contact_name, email, phone, website, address, "
        "linkedin, reason_needed. Use empty string when unknown. No markdown."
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
    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"gemini-2.0-flash:generateContent?key={settings.gemini_api_key}"
    )
    try:
        async with httpx.AsyncClient(timeout=45.0) as client:
            r = await client.post(url, json=body)
            if r.status_code != 200:
                return []
            data = r.json()
            text = (
                data.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            )
            return _parse_json_array(text)
    except Exception:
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
