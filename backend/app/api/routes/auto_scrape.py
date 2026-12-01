import asyncio

from fastapi import APIRouter, Depends

from app.api.deps import rate_limit, require_api_key
from app.config import get_settings
from app.db import get_db
from app.db.repository import load_settings, save_settings
from app.services.scrape_scheduler import get_scrape_runtime, mark_manual_scrape
from app.services.scraper import run_autonomous_scrape_job

router = APIRouter(tags=["auto-scrape"])


@router.get("/api/auto-scrape/status")
async def auto_status(_: None = Depends(rate_limit)):
    db = await get_db()
    settings = await load_settings(db)
    runtime = get_scrape_runtime()
    # Prefer live counter while running; otherwise show leads saved today if available
    today_collected = runtime["today_collected"]
    if not today_collected and settings.last_run_date:
        row = await db.fetch_one(
            "SELECT COUNT(*) AS c FROM leads WHERE date(created_at) = date('now')"
        )
        today_collected = int((row or {}).get("c") or 0)
    return {
        "status": "running" if runtime["is_running"] else "idle",
        "enabled": settings.schedule_enabled,
        "is_running": runtime["is_running"],
        "schedule_time": settings.schedule_time,
        "schedule_query": settings.schedule_query,
        "target_goal": settings.daily_target,
        "today_collected": today_collected,
        "current_city": runtime.get("current_city") or "Global Rotation",
        "last_run": settings.last_run_date,
        "next_run": f"Daily at {settings.schedule_time}" if settings.schedule_enabled else "Scheduler Stopped",
        "last_log": runtime.get("last_log") or "Autonomous Daily Scraper Engine Ready",
        "geo_priority": settings.geo_priority,
    }


@router.post("/api/auto-scrape/toggle")
async def auto_toggle(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    settings.schedule_enabled = not settings.schedule_enabled
    await save_settings(db, settings)
    return {"status": "updated", "enabled": settings.schedule_enabled}


@router.post("/api/auto-scrape/trigger-now")
async def auto_trigger(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    cfg = get_settings()

    async def _job():
        return await mark_manual_scrape(
            run_autonomous_scrape_job(
                db,
                settings.schedule_query,
                settings.daily_target,
                cfg,
            )
        )

    asyncio.create_task(_job())
    return {"status": "triggered", "message": "Autonomous lead scrape job started."}


@router.post("/api/scheduler/test-now")
async def scheduler_test(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    cfg = get_settings()

    async def _job():
        return await mark_manual_scrape(
            run_autonomous_scrape_job(
                db,
                settings.schedule_query,
                settings.daily_target,
                cfg,
            )
        )

    asyncio.create_task(_job())
    return {
        "status": "triggered",
        "message": f"Test run started for query: '{settings.schedule_query}'",
    }
