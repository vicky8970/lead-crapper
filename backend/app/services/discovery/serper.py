from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings


_LAST_SERPER_ERROR = ""


def get_last_serper_error() -> str:
    return _LAST_SERPER_ERROR


async def serper_search(
    query: str,
    settings: Settings,
    *,
    num: int = 10,
    gl: str = "us",
) -> list[dict[str, Any]]:
    global _LAST_SERPER_ERROR
    _LAST_SERPER_ERROR = ""
    if not settings.serper_api_key:
        _LAST_SERPER_ERROR = "SERPER_API_KEY missing"
        return []
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            r = await client.post(
                "https://google.serper.dev/search",
                headers={
                    "X-API-KEY": settings.serper_api_key,
                    "Content-Type": "application/json",
                },
                json={"q": query, "num": num, "gl": gl},
            )
            if r.status_code != 200:
                _LAST_SERPER_ERROR = f"Serper HTTP {r.status_code}: {r.text[:160]}"
                return []
            data = r.json()
            organic = data.get("organic") or []
            return [
                {
                    "title": item.get("title") or "",
                    "url": item.get("link") or "",
                    "snippet": item.get("snippet") or "",
                }
                for item in organic
                if item.get("link")
            ]
    except Exception as exc:
        _LAST_SERPER_ERROR = str(exc)[:160]
        return []
