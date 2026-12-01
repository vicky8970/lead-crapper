from __future__ import annotations

from datetime import datetime, timezone

from arq import cron
from arq.connections import RedisSettings

from app.config import get_settings
from app.db import close_db, init_db
from app.db.repository import load_settings
from app.services.email_agent import process_email_send_batch
from app.services.scraper import run_autonomous_scrape_job


async def startup(ctx):
    ctx["db"] = await init_db()
    ctx["settings"] = get_settings()


async def shutdown(ctx):
    await close_db()


async def email_batch_job(ctx):
    """Every 5 minutes — same cadence as Cloudflare Cron."""
    db = ctx["db"]
    settings = ctx["settings"]
    app_settings = await load_settings(db)
    if not app_settings.auto_email_send:
        return 0
    return await process_email_send_batch(db, batch_size=5, settings=settings)


async def daily_scrape_job(ctx):
    """Check every 5 minutes whether schedule_time matches (UTC)."""
    db = ctx["db"]
    settings = ctx["settings"]
    app_settings = await load_settings(db)
    if not app_settings.schedule_enabled:
        return {"skipped": "disabled"}

    now = datetime.now(timezone.utc)
    hhmm = f"{now.hour:02d}:{now.minute:02d}"
    # Match within the same 5-minute window as CF cron
    sched = app_settings.schedule_time
    try:
        sh, sm = map(int, sched.split(":"))
    except Exception:
        return {"skipped": "bad_schedule"}
    if not (now.hour == sh and sm <= now.minute < sm + 5):
        return {"skipped": "not_time"}

    run_key = f"{now.date().isoformat()}_{sched}"
    if app_settings.last_run_key == run_key:
        return {"skipped": "already_ran"}

    count = await run_autonomous_scrape_job(
        db,
        app_settings.schedule_query,
        app_settings.daily_target,
        settings,
    )
    return {"scraped": count, "run_key": run_key}


class WorkerSettings:
    functions = [email_batch_job, daily_scrape_job]
    cron_jobs = [
        cron(email_batch_job, minute={0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55}),
        cron(daily_scrape_job, minute={0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55}),
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
