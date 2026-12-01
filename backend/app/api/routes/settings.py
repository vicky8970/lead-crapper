import re

from fastapi import APIRouter, Depends

from app.api.deps import rate_limit, require_api_key
from app.db import get_db
from app.db.repository import load_settings, save_settings
from app.models.schemas import SettingsUpdate
from app.services.utils import sanitize_string

router = APIRouter(tags=["settings"])


@router.get("/api/settings")
async def get_settings_api(_: None = Depends(rate_limit)):
    db = await get_db()
    settings = await load_settings(db)
    return {**settings.model_dump(), "auto_scrape_running": False}


@router.post("/api/settings")
async def post_settings_api(
    data: SettingsUpdate,
    _: None = Depends(rate_limit),
    __: None = Depends(require_api_key),
):
    db = await get_db()
    settings = await load_settings(db)

    if data.schedule_enabled is not None:
        settings.schedule_enabled = data.schedule_enabled
    if data.schedule_time is not None:
        new_time = sanitize_string(str(data.schedule_time), 10)
        if re.match(r"^\d{1,2}:\d{2}$", new_time):
            if settings.schedule_time != new_time:
                settings.last_run_key = ""
            settings.schedule_time = new_time
            h, m = map(int, new_time.split(":"))
            settings.cron_expression = f"{m} {h} * * *"
    if data.schedule_query is not None:
        settings.schedule_query = sanitize_string(str(data.schedule_query), 300)
    if data.daily_target is not None:
        settings.daily_target = max(1, min(int(data.daily_target), 1000))
    if data.auto_email_send is not None:
        settings.auto_email_send = bool(data.auto_email_send)
    if data.email_delay_seconds is not None:
        settings.email_delay_seconds = max(10, min(int(data.email_delay_seconds), 86400))
    if data.geo_priority is not None and data.geo_priority in {"global", "india"}:
        settings.geo_priority = data.geo_priority

    await save_settings(db, settings)
    return {"status": "success", "message": "Settings updated successfully!", "settings": settings}


@router.post("/api/scheduler/stop")
async def scheduler_stop(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    settings.schedule_enabled = False
    await save_settings(db, settings)
    return {
        "status": "stopped",
        "message": "Automated daily scheduler stopped.",
        "schedule_enabled": False,
    }


@router.post("/api/scheduler/start")
async def scheduler_start(_: None = Depends(rate_limit), __: None = Depends(require_api_key)):
    db = await get_db()
    settings = await load_settings(db)
    settings.schedule_enabled = True
    await save_settings(db, settings)
    return {
        "status": "started",
        "message": "Automated daily scheduler activated.",
        "schedule_enabled": True,
    }
