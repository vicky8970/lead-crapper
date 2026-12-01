from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings


async def hunter_find_email(
    settings: Settings,
    *,
    domain: str = "",
    first_name: str = "",
    last_name: str = "",
    full_name: str = "",
    company: str = "",
) -> dict[str, Any] | None:
    """Find a published/work email via Hunter. Returns None if not found."""
    if not settings.hunter_api_key:
        return None

    params: dict[str, Any] = {"api_key": settings.hunter_api_key}
    endpoint = "https://api.hunter.io/v2/email-finder"

    if domain and (first_name or full_name):
        params["domain"] = domain
        if first_name:
            params["first_name"] = first_name
        if last_name:
            params["last_name"] = last_name
        if full_name and not first_name:
            parts = full_name.strip().split()
            if parts:
                params["first_name"] = parts[0]
                if len(parts) > 1:
                    params["last_name"] = parts[-1]
        if company:
            params["company"] = company
    elif domain:
        # Domain search — pick best personal (non-role) email
        endpoint = "https://api.hunter.io/v2/domain-search"
        params["domain"] = domain
        params["limit"] = 5
        params["type"] = "personal"
    else:
        return None

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            r = await client.get(endpoint, params=params)
            if r.status_code != 200:
                return None
            data = (r.json() or {}).get("data") or {}
            if "email" in data and data.get("email"):
                score = float(data.get("score") or 0)
                if score < 50:
                    return None
                return {
                    "email": str(data["email"]).lower(),
                    "score": score,
                    "source": "hunter_finder",
                }
            emails = data.get("emails") or []
            for item in emails:
                email = (item.get("value") or "").lower()
                score = float(item.get("confidence") or item.get("score") or 0)
                etype = (item.get("type") or "").lower()
                if not email or "@" not in email:
                    continue
                if etype == "personal" and score >= 50:
                    return {"email": email, "score": score, "source": "hunter_domain"}
            for item in emails:
                email = (item.get("value") or "").lower()
                score = float(item.get("confidence") or item.get("score") or 0)
                if email and score >= 70:
                    return {"email": email, "score": score, "source": "hunter_domain"}
    except Exception:
        return None
    return None
