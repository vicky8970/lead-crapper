"""In-process auto-scrape loop (Render has no separate ARQ worker)."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone

from app.config import get_settings
from app.db import get_db
from app.db.repository import load_india_settings, load_settings, save_settings
from app.services.india_agent import run_autonomous_india_scrape_job
from app.services.scraper import run_autonomous_scrape_job

logger = logging.getLogger("scrape_scheduler")

_task: asyncio.Task | None = None
_stop = asyncio.Event()
_is_running = False
_today_collected = 0
_last_log = "Autonomous Daily Scraper Engine Ready"
_current_city = "Global Rotation"


def get_scrape_runtime() -> dict:
    return {
        "is_running": _is_running,
        "today_collected": _today_collected,
        "last_log": _last_log,
        "current_city": _current_city,
    }


async def _loop() -> None:
    global _is_running, _today_collected, _last_log, _current_city
    await asyncio.sleep(45)
    while not _stop.is_set():
        try:
            settings = get_settings()
            db = await get_db()
            app = await load_settings(db)
            if app.schedule_enabled and not _is_running:
                now = datetime.now(timezone.utc)
                # Run once per day at schedule_time (±5 min), plus allow manual trigger anytime
                try:
                    sh, sm = map(int, (app.schedule_time or "09:00").split(":"))
                except Exception:
                    sh, sm = 9, 0
                due = now.hour == sh and sm <= now.minute < sm + 5
                run_key = f"{now.date().isoformat()}_{app.schedule_time}"
                if due and app.last_run_key != run_key:
                    _is_running = True
                    _last_log = f"Starting scheduled scrape: {app.schedule_query}"
                    _current_city = "Global Rotation"
                    try:
                        count = await run_autonomous_scrape_job(
                            db,
                            app.schedule_query,
                            app.daily_target,
                            settings,
                        )
                        _today_collected = count
                        _last_log = f"Scheduled scrape finished: {count} leads"
                        app.last_run_date = now.date().isoformat()
                        app.last_run_key = run_key
                        await save_settings(db, app)
                    except Exception as exc:  # noqa: BLE001
                        _last_log = f"Scheduled scrape error: {exc}"
                        logger.warning("scrape_scheduler error: %s", exc)
                    finally:
                        _is_running = False

            # India Business Owner daily scheduled scrape (when enabled)
            india_cfg = await load_india_settings(db)
            if india_cfg.get("schedule_enabled"):
                now = datetime.now(timezone.utc)
                try:
                    ish, ism = map(int, (india_cfg.get("schedule_time") or "10:00").split(":"))
                except Exception:
                    ish, ism = 10, 0
                idue = now.hour == ish and ism <= now.minute < ism + 5
                irun_key = f"{now.date().isoformat()}_{india_cfg.get('schedule_time') or '10:00'}"
                if idue and india_cfg.get("last_run_key") != irun_key:
                    try:
                        await run_autonomous_india_scrape_job(
                            db,
                            india_cfg["schedule_query"],
                            india_cfg["daily_target"],
                            settings,
                        )
                    except Exception as exc:  # noqa: BLE001
                        logger.warning("india_scrape_scheduler error: %s", exc)
        except Exception as exc:  # noqa: BLE001
            logger.warning("scrape_scheduler loop error: %s", exc)
        try:
            await asyncio.wait_for(_stop.wait(), timeout=60)
        except asyncio.TimeoutError:
            pass


def start_scrape_scheduler() -> None:
    global _task
    if _task and not _task.done():
        return
    _stop.clear()
    _task = asyncio.create_task(_loop(), name="scrape-scheduler")


async def stop_scrape_scheduler() -> None:
    global _task
    _stop.set()
    if _task:
        try:
            await asyncio.wait_for(_task, timeout=5)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            _task.cancel()
        _task = None


async def mark_manual_scrape(coro) -> int:
    """Wrap a scrape job with runtime status for the UI."""
    global _is_running, _today_collected, _last_log
    if _is_running:
        return 0
    _is_running = True
    _last_log = "Manual scrape started"
    try:
        count = await coro
        _today_collected = count
        _last_log = f"Manual scrape finished: {count} leads"
        return count
    except Exception as exc:  # noqa: BLE001
        _last_log = f"Manual scrape error: {exc}"
        raise
    finally:
        _is_running = False
