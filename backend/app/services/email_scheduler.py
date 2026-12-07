"""In-process email drain loop for Render web service (no ARQ worker required)."""

from __future__ import annotations

import asyncio
import logging

from app.config import get_settings
from app.db import get_db
from app.db.repository import load_settings
from app.services.email_agent import process_email_send_batch

logger = logging.getLogger("email_scheduler")

_task: asyncio.Task | None = None
_stop = asyncio.Event()


async def _loop() -> None:
    # Stagger first run so DB init settles
    await asyncio.sleep(20)
    while not _stop.is_set():
        interval = 300
        try:
            settings = get_settings()
            db = await get_db()
            app_settings = await load_settings(db)
            interval = max(60, min(int(app_settings.email_delay_seconds or 300), 900))
            if app_settings.auto_email_send and settings.resend_api_key:
                sent = await process_email_send_batch(db, batch_size=1, settings=settings)
                if sent:
                    logger.info("email_scheduler sent=%s", sent)
        except Exception as exc:  # noqa: BLE001 — keep loop alive
            logger.warning("email_scheduler error: %s", exc)
        try:
            await asyncio.wait_for(_stop.wait(), timeout=interval)
        except asyncio.TimeoutError:
            pass


def start_email_scheduler() -> None:
    global _task
    if _task and not _task.done():
        return
    _stop.clear()
    _task = asyncio.create_task(_loop(), name="email-scheduler")


async def stop_email_scheduler() -> None:
    global _task
    _stop.set()
    if _task:
        try:
            await asyncio.wait_for(_task, timeout=5)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            _task.cancel()
        _task = None
