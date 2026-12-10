from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import PlainTextResponse
from sse_starlette.sse import EventSourceResponse

from app.api.deps import rate_limit, require_api_key
from app.config import get_settings
from app.db import get_db
from app.db.repository import (
    clear_all_india_leads,
    generate_india_leads_csv,
    get_india_lead_metrics,
    load_india_settings,
    save_india_settings,
    search_india_leads,
)
from app.services.india_agent import (
    india_scrape_pipeline,
    run_autonomous_india_scrape_job,
)
from app.services.utils import sanitize_string

router = APIRouter(tags=["india"])

_india_runtime: dict = {
    "is_running": False,
    "today_collected": 0,
    "last_log": "India Business Owner Agent Ready",
    "current_city": "India Rotation",
}


async def _run_india_tracked(db, query: str, target_count: int, cfg) -> int:
    if _india_runtime["is_running"]:
        return 0
    _india_runtime["is_running"] = True
    _india_runtime["last_log"] = f"Running India scrape: {query}"
    try:
        count = await run_autonomous_india_scrape_job(db, query, target_count, cfg)
        _india_runtime["today_collected"] = count
        _india_runtime["last_log"] = f"India scrape finished: {count} leads saved"
        return count
    except Exception as exc:  # noqa: BLE001
        _india_runtime["last_log"] = f"India scrape error: {exc}"
        raise
    finally:
        _india_runtime["is_running"] = False


@router.get("/api/india/leads")
async def api_india_leads(q: str | None = None, _: None = Depends(rate_limit)):
    db = await get_db()
    query = sanitize_string(q or "", 100)
    leads = await search_india_leads(db, query)
    return {"count": len(leads), "leads": leads}


@router.get("/api/india/leads/metrics")
async def api_india_metrics(_: None = Depends(rate_limit)):
    db = await get_db()
    return await get_india_lead_metrics(db)


@router.get("/api/india/scrape/stream")
async def india_scrape_stream(
    prompt: str | None = None,
    city: str | None = None,
    industry: str | None = None,
    target_count: int = Query(default=50, ge=1, le=200),
    _: None = Depends(rate_limit),
):
    settings = get_settings()
    raw_prompt = sanitize_string(prompt, 300)
    if raw_prompt:
        user_prompt = raw_prompt
    else:
        c2 = sanitize_string(city, 100) or "Mumbai"
        ind = sanitize_string(industry, 150) or "manufacturers and retailers"
        user_prompt = f"{ind} in {c2}"

    db = await get_db()

    async def event_generator():
        async for event in india_scrape_pipeline(
            user_prompt, db, settings, target_count=target_count
        ):
            yield {"data": json.dumps(event)}

    return EventSourceResponse(event_generator())


@router.post("/api/india/scrape/stop")
async def india_scrape_stop(_: None = Depends(rate_limit)):
    return {
        "status": "stopped",
        "message": "Close the SSE connection to stop the India scrape.",
    }


@router.get("/api/india/download/csv")
async def api_india_csv(_: None = Depends(rate_limit)):
    db = await get_db()
    csv_data = await generate_india_leads_csv(db)
    return PlainTextResponse(
        csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="india_leads.csv"'},
    )


@router.post("/api/india/clear")
async def api_india_clear(
    request: Request,
    confirm: str | None = Query(default=None),
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    ok = confirm == "true"
    if not ok:
        try:
            body = await request.json()
            ok = body.get("confirm") is True or body.get("confirm") == "true"
        except Exception:
            ok = False
    if not ok:
        return {
            "status": "error",
            "message": "Confirmation parameter 'confirm=true' is required to clear India leads.",
        }
    db = await get_db()
    result = await clear_all_india_leads(db)
    return {"status": "success", **result}


@router.get("/api/india/auto-scrape/status")
async def india_auto_status(_: None = Depends(rate_limit)):
    db = await get_db()
    settings = await load_india_settings(db)
    today_collected = _india_runtime["today_collected"]
    if not today_collected:
        row = await db.fetch_one(
            "SELECT COUNT(*) AS c FROM india_leads WHERE date(created_at) = date('now')"
        )
        today_collected = int((row or {}).get("c") or 0)
    return {
        "status": "running" if _india_runtime["is_running"] else "idle",
        "enabled": settings["schedule_enabled"],
        "is_running": _india_runtime["is_running"],
        "schedule_time": settings["schedule_time"],
        "schedule_query": settings["schedule_query"],
        "target_goal": settings["daily_target"],
        "today_collected": today_collected,
        "current_city": _india_runtime["current_city"],
        "last_run": settings["last_run_date"],
        "next_run": f"Daily at {settings['schedule_time']}"
        if settings["schedule_enabled"]
        else "Scheduler Stopped",
        "last_log": _india_runtime["last_log"],
    }


@router.post("/api/india/auto-scrape/toggle")
async def india_auto_toggle(
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    db = await get_db()
    settings = await load_india_settings(db)
    settings["schedule_enabled"] = not settings["schedule_enabled"]
    await save_india_settings(db, settings)
    return {"status": "updated", "enabled": settings["schedule_enabled"]}


@router.post("/api/india/auto-scrape/trigger-now")
async def india_auto_trigger(
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    db = await get_db()
    settings = await load_india_settings(db)
    cfg = get_settings()
    asyncio.create_task(
        _run_india_tracked(
            db,
            settings["schedule_query"],
            settings["daily_target"],
            cfg,
        )
    )
    return {"status": "triggered", "message": "India business owner scrape job started."}


@router.get("/api/india/settings")
async def india_get_settings(_: None = Depends(rate_limit)):
    db = await get_db()
    return await load_india_settings(db)


@router.post("/api/india/settings")
async def india_update_settings(
    request: Request,
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    db = await get_db()
    cur = await load_india_settings(db)
    try:
        body = await request.json()
    except Exception:
        body = {}
    if "schedule_enabled" in body:
        cur["schedule_enabled"] = bool(body["schedule_enabled"])
    if body.get("schedule_time"):
        cur["schedule_time"] = sanitize_string(str(body["schedule_time"]), 20)
    if body.get("schedule_query"):
        cur["schedule_query"] = sanitize_string(str(body["schedule_query"]), 300)
    if body.get("daily_target"):
        cur["daily_target"] = max(1, min(int(body["daily_target"]), 200))
    await save_india_settings(db, cur)
    return {"status": "saved", "settings": cur}
