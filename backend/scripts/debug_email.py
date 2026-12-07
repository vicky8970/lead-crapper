import asyncio
import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

key = os.getenv("RESEND_API_KEY")
frm = os.getenv("RESEND_FROM_EMAIL")
to = os.getenv("NOTIFY_EMAIL")

r = httpx.post(
    "https://api.resend.com/emails",
    headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    json={
        "from": frm,
        "to": [to],
        "subject": "LeadScraper automation test",
        "text": "Email automation debug test",
    },
    timeout=30,
)
print("RESEND_TEST", r.status_code, r.text[:400])

account = os.getenv("CLOUDFLARE_ACCOUNT_ID")
db = os.getenv("CLOUDFLARE_D1_DATABASE_ID")
token = os.getenv("CLOUDFLARE_API_TOKEN")
url = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"


async def q(sql: str):
    async with httpx.AsyncClient(timeout=30) as c:
        resp = await c.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"sql": sql},
        )
        data = resp.json()
        return (data.get("result") or [{}])[0].get("results") or []


async def main():
    fails = await q(
        "SELECT status, lead_email, subject FROM email_campaigns WHERE status!='sent' ORDER BY id DESC LIMIT 10"
    )
    print("FAILS", fails)
    conf = await q(
        "SELECT email, email_confidence, verification_status, need_score FROM leads "
        "WHERE email IS NOT NULL AND email!='' ORDER BY id DESC LIMIT 10"
    )
    print("LEADS", conf)
    pending = await q(
        "SELECT COUNT(*) AS c FROM leads WHERE email IS NOT NULL AND email!='' "
        "AND email NOT IN (SELECT lead_email FROM email_campaigns) AND need_score>=40"
    )
    print("PENDING_GE40", pending)
    pending2 = await q(
        "SELECT COUNT(*) AS c FROM leads WHERE email IS NOT NULL AND email!='' "
        "AND email NOT IN (SELECT lead_email FROM email_campaigns)"
    )
    print("PENDING_ALL", pending2)


asyncio.run(main())
