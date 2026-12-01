from __future__ import annotations

from typing import Any

import aiosqlite

from app.db.base import Database


class SQLiteDatabase(Database):
    def __init__(self, path: str) -> None:
        self.path = path
        self._conn: aiosqlite.Connection | None = None

    async def _connection(self) -> aiosqlite.Connection:
        if self._conn is None:
            self._conn = await aiosqlite.connect(self.path)
            self._conn.row_factory = aiosqlite.Row
            await self._conn.execute("PRAGMA journal_mode=WAL")
            await self._conn.execute("PRAGMA foreign_keys=ON")
        return self._conn

    async def execute(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any]:
        conn = await self._connection()
        cur = await conn.execute(sql, tuple(params or []))
        await conn.commit()
        rows = [dict(r) for r in await cur.fetchall()] if cur.description else []
        return {
            "results": rows,
            "success": True,
            "changes": cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0,
            "last_row_id": cur.lastrowid,
            "meta": {},
        }

    async def fetch_all(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> list[dict[str, Any]]:
        conn = await self._connection()
        cur = await conn.execute(sql, tuple(params or []))
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def fetch_one(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any] | None:
        rows = await self.fetch_all(sql, params)
        return rows[0] if rows else None

    async def init_schema(self, schema_sql: str) -> None:
        conn = await self._connection()
        await conn.executescript(schema_sql)
        await conn.commit()

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None
