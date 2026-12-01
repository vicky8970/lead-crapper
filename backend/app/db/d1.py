from __future__ import annotations

from typing import Any

import httpx

from app.db.base import Database


class D1Database(Database):
    """Cloudflare D1 via official REST /query API (used from Render)."""

    def __init__(self, account_id: str, database_id: str, api_token: str) -> None:
        self.account_id = account_id
        self.database_id = database_id
        self.api_token = api_token
        self._client = httpx.AsyncClient(
            base_url=(
                f"https://api.cloudflare.com/client/v4/accounts/{account_id}"
                f"/d1/database/{database_id}"
            ),
            headers={
                "Authorization": f"Bearer {api_token}",
                "Content-Type": "application/json",
            },
            timeout=60.0,
        )

    async def _query(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"sql": sql}
        if params is not None:
            payload["params"] = [None if p is None else p for p in list(params)]

        resp = await self._client.post("/query", json=payload)
        resp.raise_for_status()
        data = resp.json()
        if not data.get("success"):
            errors = data.get("errors") or [{"message": "Unknown D1 error"}]
            raise RuntimeError(f"D1 error: {errors[0].get('message', errors)}")

        result_list = data.get("result") or []
        if not result_list:
            return {"results": [], "success": True, "changes": 0, "last_row_id": None, "meta": {}}

        first = result_list[0]
        meta = first.get("meta") or {}
        return {
            "results": first.get("results") or [],
            "success": bool(first.get("success", True)),
            "changes": meta.get("changes", 0) or 0,
            "last_row_id": meta.get("last_row_id"),
            "meta": meta,
        }

    async def execute(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any]:
        return await self._query(sql, params)

    async def fetch_all(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> list[dict[str, Any]]:
        out = await self._query(sql, params)
        rows = out.get("results") or []
        return [dict(r) for r in rows]

    async def fetch_one(
        self, sql: str, params: list[Any] | tuple[Any, ...] | None = None
    ) -> dict[str, Any] | None:
        rows = await self.fetch_all(sql, params)
        return rows[0] if rows else None

    async def init_schema(self, schema_sql: str) -> None:
        # D1 accepts multiple statements separated by semicolons.
        # Ignore "already exists" style failures so bootstrapping is idempotent.
        statements = [s.strip() for s in schema_sql.split(";") if s.strip()]
        for stmt in statements:
            try:
                await self._query(stmt)
            except Exception as exc:
                msg = str(exc).lower()
                if "already exists" in msg or "duplicate" in msg:
                    continue
                raise

    async def close(self) -> None:
        await self._client.aclose()
