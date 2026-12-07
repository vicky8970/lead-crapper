import asyncio
import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

account = os.getenv("CLOUDFLARE_ACCOUNT_ID")
db = os.getenv("CLOUDFLARE_D1_DATABASE_ID")
token = os.getenv("CLOUDFLARE_API_TOKEN")
url = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"


async def main():
    async with httpx.AsyncClient(timeout=30) as c:
        resp = await c.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"sql": "SELECT key, value FROM settings ORDER BY key"},
        )
        rows = (resp.json().get("result") or [{}])[0].get("results") or []
        for r in rows:
            k = r.get("key")
            v = str(r.get("value") or "")
            if any(x in k.lower() for x in ("pass", "secret", "token", "key")):
                print(k, "=", "<redacted>", "len", len(v))
            else:
                print(k, "=", v[:120])


asyncio.run(main())
