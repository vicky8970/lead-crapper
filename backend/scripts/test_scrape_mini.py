import asyncio
import sys

from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

from app.config import get_settings
from app.db import close_db, init_db
from app.services.scraper import scrape_pipeline


async def main() -> None:
    settings = get_settings()
    # Local test against D1 if configured
    settings.db_backend = "d1"  # type: ignore
    db = await init_db()
    saved = 0
    async for ev in scrape_pipeline(
        "construction companies in Dallas needing website",
        db,
        settings,
        target_count=3,
    ):
        t = ev.get("type")
        if t == "log":
            print("LOG", ev.get("message"))
        elif t == "lead":
            saved += 1
            d = ev.get("data") or {}
            print("LEAD", d.get("company_name"), d.get("email"), d.get("need_score"))
        elif t == "done":
            print("DONE", ev.get("message"), "valid_count", ev.get("valid_count"))
    print("saved_events", saved)
    await close_db()


if __name__ == "__main__":
    asyncio.run(main())
