"""Quick infra check: Redis + Cloudflare D1."""
from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

import httpx
import redis
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")
load_dotenv(Path(__file__).resolve().parents[1] / ".env")


async def d1_query(sql: str) -> list[dict]:
    account = os.getenv("CLOUDFLARE_ACCOUNT_ID", "")
    db = os.getenv("CLOUDFLARE_D1_DATABASE_ID") or os.getenv("CLOUDFLARE_DATABASE_ID", "")
    token = os.getenv("CLOUDFLARE_API_TOKEN") or os.getenv("CLOUDFLARE_D1_TOKEN", "")
    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"sql": sql},
        )
        data = resp.json()
        if not data.get("success"):
            raise RuntimeError(data)
        return data["result"][0].get("results") or []


async def main() -> int:
    redis_url = os.getenv("REDIS_URL", "")
    print("redis_url_set", bool(redis_url))
    client = redis.from_url(redis_url, socket_connect_timeout=10)
    print("redis_ping", client.ping())

    leads = await d1_query("SELECT COUNT(*) AS c FROM leads")
    print("d1_leads", leads[0]["c"])
    cols = await d1_query("PRAGMA table_info(leads)")
    names = {c["name"] for c in cols}
    print("need_score", "need_score" in names)
    print("email_confidence", "email_confidence" in names)
    tables = await d1_query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='suppression_list'"
    )
    print("suppression_table", bool(tables))
    settings = await d1_query(
        "SELECT key, value FROM settings WHERE key IN ('daily_target','geo_priority','auto_email_send')"
    )
    print("settings", settings)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
