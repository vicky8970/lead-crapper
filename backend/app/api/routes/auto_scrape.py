import asyncio

from fastapi import APIRouter, Depends

from app.api.deps import rate_limit, require_api_key
from app.config import get_settings
from app.db import get_db
from app.db.repository import load_settings, save_settings
from app.services.scraper import run_autonomous_scrape_job

router = APIRouter(tags=["auto-scrape"])


@router.get("/api/auto-scrape/status")
async def auto_status(_: None = Depends(rate_limit)):
    db = await get_db()
    settings = await load_settings(db)
    return {
        "status": "idle",
        "enabled": settings.schedule_enabled,
        "is_running": False,
        "schedule_time": settings.schedule_time,
        "schedule_query": settings.schedule_query,
        "target_goal": settings.daily_target,
        "last_run": settings.last_run_date,
        "next_run": f"Daily at {settings.schedule_time}" if settings.schedule_enabled else "Scheduler Stopped",
        "last_log": "Autonomous Daily Scraper Engine Ready",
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
    asyncio.create_task(
        run_autonomous_scrape_job(
            db,
            settings.schedule_query,
            settings.daily_target,
            get_settings(),
        )
    )
    return {"status": "triggered", "message": "Autonomous lead scrape job started."}


@router.post("/api/scheduler/test-now")
async def scheduler_test(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    asyncio.create_task(
        run_autonomous_scrape_job(
            db,
            settings.schedule_query,
            settings.daily_target,
            get_settings(),
        )
    )
    return {
        "status": "triggered",
        "message": f"Test run started for query: '{settings.schedule_query}'",
    }
