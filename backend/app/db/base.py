"""Database backend abstraction: local SQLite or Cloudflare D1 REST."""

from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

from app.config import Settings, get_settings


class Database(ABC):
    @abstractmethod
    async def execute(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any]:
        """Run a statement. Returns {results, meta, success, changes, last_row_id}."""

    @abstractmethod
    async def fetch_all(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> list[dict[str, Any]]:
        ...

    @abstractmethod
    async def fetch_one(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any] | None:
        ...

    @abstractmethod
    async def init_schema(self, schema_sql: str) -> None:
        ...

    @abstractmethod
    async def close(self) -> None:
        ...


_db: Database | None = None


def schema_path() -> Path:
    return Path(__file__).with_name("schema.sql")


async def _sqlite_database(settings: Settings) -> "Database":
    from app.db.sqlite import SQLiteDatabase

    path = Path(settings.sqlite_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    return SQLiteDatabase(str(path))


async def _apply_schema_and_migrations(db: Database) -> None:
    sql = schema_path().read_text(encoding="utf-8")
    await db.init_schema(sql)
    await _migrate_leads_columns(db)


async def create_database(settings: Settings | None = None) -> Database:
    settings = settings or get_settings()
    if settings.db_backend == "d1":
        if not settings.d1_configured:
            raise RuntimeError(
                "DB_BACKEND=d1 but Cloudflare D1 credentials are incomplete. "
                "Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, CLOUDFLARE_D1_DATABASE_ID."
            )
        from app.db.d1 import D1Database

        return D1Database(
            account_id=settings.cloudflare_account_id,
            database_id=settings.cloudflare_d1_database_id,
            api_token=settings.cloudflare_api_token,
        )

    return await _sqlite_database(settings)


async def get_db() -> Database:
    global _db
    if _db is None:
        _db = await create_database()
    return _db


async def init_db() -> Database:
    global _db
    settings = get_settings()

    try:
        _db = await create_database(settings)
    except Exception as exc:
        if settings.db_backend != "d1":
            raise
        print(
            "[db] Cloudflare D1 unavailable — falling back to ephemeral SQLite. "
            f"Restore D1 env vars on Render. Error: {exc}"
        )
        _db = await _sqlite_database(settings)

    try:
        await _apply_schema_and_migrations(_db)
    except Exception as schema_exc:
        if settings.db_backend == "d1":
            print(f"[db] schema migrate skipped (continuing with D1): {schema_exc}")
        else:
            raise

    if settings.db_backend == "d1":
        try:
            row = await _db.fetch_one("SELECT COUNT(*) AS c FROM leads")
            print(f"[db] D1 ready, leads={row.get('c') if row else '?'}")
        except Exception as probe_exc:
            print(f"[db] D1 probe warning: {probe_exc}")
    elif settings.app_env == "production":
        print(
            "[db] WARNING: DB_BACKEND is not 'd1' in production — "
            "set DB_BACKEND=d1 and Cloudflare vars on Render."
        )

    return _db


async def _migrate_leads_columns(db: Database) -> None:
    extras = [
        ("need_score", "INTEGER DEFAULT 0"),
        ("need_tags", "TEXT DEFAULT ''"),
        ("industry", "TEXT DEFAULT ''"),
        ("company_size_band", "TEXT DEFAULT ''"),
        ("location", "TEXT DEFAULT ''"),
        ("email_confidence", "REAL DEFAULT 0"),
        ("verification_status", "TEXT DEFAULT 'unverified'"),
        ("verified_at", "TEXT DEFAULT ''"),
        ("domain", "TEXT DEFAULT ''"),
        ("website_status", "TEXT DEFAULT ''"),
        ("score", "INTEGER DEFAULT 0"),
        ("source_prompt", "TEXT DEFAULT ''"),
        ("raw_json", "TEXT DEFAULT ''"),
        ("email_sent_at", "DATETIME"),
        ("resend_queued_at", "DATETIME"),
        ("resend_sent_at", "DATETIME"),
    ]
    try:
        existing = {
            (r.get("name") or r.get("NAME") or "").lower()
            for r in await db.fetch_all("PRAGMA table_info(leads)")
        }
    except Exception:
        return
    if not existing:
        return
    for col, typedef in extras:
        if col.lower() not in existing:
            try:
                await db.execute(f"ALTER TABLE leads ADD COLUMN {col} {typedef}")
            except Exception:
                pass


async def close_db() -> None:
    global _db
    if _db is not None:
        await _db.close()
        _db = None