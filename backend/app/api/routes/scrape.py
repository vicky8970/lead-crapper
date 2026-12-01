import json

from fastapi import APIRouter, Depends, Query
from sse_starlette.sse import EventSourceResponse

from app.api.deps import rate_limit
from app.config import get_settings
from app.db import get_db
from app.services.scraper import scrape_pipeline
from app.services.utils import sanitize_string

router = APIRouter(tags=["scrape"])


@router.get("/api/scrape/stream")
async def scrape_stream(
    prompt: str | None = None,
    city: str | None = None,
    country: str | None = None,
    industry: str | None = None,
    target_count: int = Query(default=25, ge=1, le=500),
    _: None = Depends(rate_limit),
):
    settings = get_settings()
    raw_prompt = sanitize_string(prompt, 300)
    if raw_prompt:
        user_prompt = raw_prompt
    else:
        c2 = sanitize_string(city, 100) or "New York"
        co = sanitize_string(country, 100) or "USA"
        ind = sanitize_string(industry, 150) or "small businesses needing website development"
        user_prompt = f"{ind} in {c2}, {co}"

    db = await get_db()

    async def event_generator():
        async for event in scrape_pipeline(user_prompt, db, settings, target_count=target_count):
            yield {"data": json.dumps(event)}

    return EventSourceResponse(event_generator())


@router.post("/api/scrape/stop")
async def scrape_stop(_: None = Depends(rate_limit)):
    return {
        "status": "stopped",
        "message": "Close the SSE connection to stop the scrape.",
    }
