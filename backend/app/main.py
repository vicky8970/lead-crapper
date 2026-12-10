from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.services.outreach_template import OUTREACH_SUBJECT_DEFAULT
from app.api.routes import api_router
from app.config import get_settings
from app.db import close_db, init_db
from app.services.email_scheduler import start_email_scheduler, stop_email_scheduler
from app.services.scrape_scheduler import start_scrape_scheduler, stop_scrape_scheduler


@asynccontextmanager
async def lifespan(_: FastAPI):
    await init_db()
    start_email_scheduler()
    start_scrape_scheduler()
    yield
    await stop_email_scheduler()
    await stop_scrape_scheduler()
    await close_db()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="LeadScraper AI",
        version=__version__,
        description="Python AI lead generation & email marketing platform (Render + Cloudflare D1)",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-API-Key", "X-Requested-With"],
        max_age=86400,
    )

    @app.get("/api/health")
    async def health():
        return {
            "status": "ok",
            "version": __version__,
            "db_backend": settings.db_backend,
            "geo_priority": settings.geo_priority,
            "auto_email_send_default": settings.auto_email_send,
            "outreach_subject": OUTREACH_SUBJECT_DEFAULT,
        }

    app.include_router(api_router)

    # Serve vanilla SPA from ../public (repo root)
    public_dir = Path(__file__).resolve().parents[2] / "public"
    if public_dir.exists():
        app.mount("/assets-static", StaticFiles(directory=str(public_dir)), name="public-static")

        @app.get("/")
        async def spa_root():
            return FileResponse(public_dir / "index.html")

        @app.get("/index.html")
        async def spa_index():
            return FileResponse(public_dir / "index.html")

        @app.get("/india")
        @app.get("/india/")
        @app.get("/india.html")
        async def spa_india():
            india_file = public_dir / "india.html"
            return FileResponse(india_file if india_file.exists() else public_dir / "index.html")

        @app.get("/email_template.html")
        async def email_template():
            return FileResponse(public_dir / "email_template.html")

    return app


app = create_app()
