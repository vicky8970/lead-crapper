import asyncio
import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(r"d:\Projects\lead-scraperZx\.env", override=True)

account = os.getenv("CLOUDFLARE_ACCOUNT_ID")
db = os.getenv("CLOUDFLARE_D1_DATABASE_ID")
token = os.getenv("CLOUDFLARE_API_TOKEN")
url = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"


async def q(sql: str):
    async with httpx.AsyncClient(timeout=30) as c:
        r = await c.post(url, headers={"Authorization": f"Bearer {token}"}, json={"sql": sql})
        return (r.json().get("result") or [{}])[0].get("results") or []


async def main():
    print("campaigns", await q("SELECT status, COUNT(*) AS c FROM email_campaigns GROUP BY status"))
    print("leads_email", await q("SELECT COUNT(*) AS c FROM leads WHERE email IS NOT NULL AND email!=''"))
    print(
        "leads_ge20",
        await q(
            "SELECT COUNT(*) AS c FROM leads WHERE email IS NOT NULL AND email!='' AND need_score>=20"
        ),
    )
    print(
        "unsent",
        await q(
            "SELECT COUNT(*) AS c FROM leads WHERE email IS NOT NULL AND email!='' AND need_score>=20 "
            "AND email NOT IN (SELECT lead_email FROM email_campaigns WHERE status IN "
            "('sent','suppressed','invalid_mailbox','skipped','failed'))"
        ),
    )
    print(
        "sample",
        await q(
            "SELECT email, need_score, email_confidence, verification_status FROM leads "
            "WHERE email IS NOT NULL AND email!='' ORDER BY need_score DESC LIMIT 5"
        ),
    )


asyncio.run(main())
