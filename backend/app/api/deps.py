from __future__ import annotations

from collections import defaultdict, deque
from time import time

from fastapi import Header, HTTPException, Request

from app.config import get_settings

_rate_buckets: dict[str, deque[float]] = defaultdict(deque)


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    if request.client:
        return request.client.host
    return "127.0.0.1"


async def rate_limit(request: Request) -> None:
    ip = client_ip(request)
    now = time()
    window = 60.0
    path = request.url.path
    max_allowed = 15 if path in {
        "/api/email/send-now",
        "/api/clear",
        "/api/auto-scrape/trigger-now",
        "/api/email/drain-queue",
        "/api/email/queue-resend",
    } else 120

    bucket = _rate_buckets[ip]
    while bucket and bucket[0] <= now - window:
        bucket.popleft()
    if len(bucket) >= max_allowed:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Please wait a minute before retrying.")
    bucket.append(now)


async def optional_api_key(x_api_key: str | None = Header(default=None, alias="X-API-Key")) -> None:
    """
    In production, require API key for mutating endpoints.
    Development keeps open for SPA parity with the old Workers app.
    """
    settings = get_settings()
    if settings.app_env != "production":
        return
    # Allow read endpoints without key when same-origin SPA is served by FastAPI.
    # Mutating routes call require_api_key explicitly where needed.
    if x_api_key and x_api_key != settings.api_key:
        raise HTTPException(status_code=401, detail="Invalid API key")


def _same_origin_dashboard(request: Request) -> bool:
    """Allow mutating calls from the SPA served by this FastAPI app (no key in browser)."""
    host = (request.url.hostname or "").lower()
    if not host:
        return False
    for raw in (request.headers.get("origin"), request.headers.get("referer")):
        if raw and host in raw.lower():
            return True
    return False


async def require_api_key(
    request: Request,
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
) -> None:
    settings = get_settings()
    if settings.app_env == "development":
        return
    if _same_origin_dashboard(request):
        return
    if not x_api_key or x_api_key != settings.api_key:
        raise HTTPException(status_code=401, detail="Valid X-API-Key header required")
