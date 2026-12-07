import asyncio
import os
import sys
import time

import httpx
from dotenv import dotenv_values

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
vals = dotenv_values(r"d:\Projects\lead-scraperZx\.env")
SID = "srv-dabsk0e7bikc73e5bgq0"
rh = {
    "Authorization": f"Bearer {vals.get('RENDER_API_KEY')}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}
account = vals.get("CLOUDFLARE_ACCOUNT_ID")
db = vals.get("CLOUDFLARE_D1_DATABASE_ID")
cf = vals.get("CLOUDFLARE_API_TOKEN")
d1 = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"


async def cleanup():
    sqls = [
        # clear corrupted / fake / role emails from leads so they don't re-enter queue
        """
        UPDATE leads SET email = NULL
        WHERE lower(email) LIKE '%u003e%'
           OR lower(email) LIKE '%u003c%'
           OR lower(email) LIKE 'johndoe@%'
           OR lower(email) LIKE 'janedoe@%'
           OR lower(email) LIKE '%@email.com'
           OR lower(email) LIKE 'info@%'
           OR lower(email) LIKE 'support@%'
           OR lower(email) LIKE 'customercare@%'
           OR lower(email) LIKE 'contributors@%'
           OR lower(email) LIKE 'queries@%'
           OR lower(email) LIKE 'rfq@%'
           OR lower(email) LIKE '%.gov'
           OR lower(email) LIKE '%.org'
        """,
        """
        DELETE FROM email_campaigns
        WHERE lower(lead_email) LIKE '%u003e%'
           OR lower(lead_email) LIKE 'johndoe@%'
           OR lower(lead_email) LIKE '%@email.com'
           OR lower(lead_email) LIKE 'customercare@%'
           OR lower(lead_email) LIKE 'contributors@%'
           OR lower(lead_email) LIKE 'support@%'
           OR status IN ('failed', 'error')
        """,
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_email_send', 'true')",
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('schedule_enabled', 'true')",
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('email_delay_seconds', '300')",
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('daily_target', '100')",
    ]
    async with httpx.AsyncClient(timeout=60) as c:
        for sql in sqls:
            r = await c.post(
                d1,
                headers={"Authorization": f"Bearer {cf}"},
                json={"sql": sql},
            )
            print("D1", r.status_code, sql.strip()[:60].replace("\n", " "), r.text[:100])


asyncio.run(cleanup())

payload = [
    {"key": k, "value": v}
    for k, v in {
        "APP_ENV": "production",
        "API_KEY": vals.get("API_KEY") or "",
        "CORS_ORIGINS": "*",
        "GEO_PRIORITY": vals.get("GEO_PRIORITY") or "global",
        "DAILY_TARGET_DEFAULT": "100",
        "AUTO_EMAIL_SEND": "true",
        "DB_BACKEND": "d1",
        "CLOUDFLARE_ACCOUNT_ID": vals.get("CLOUDFLARE_ACCOUNT_ID") or "",
        "CLOUDFLARE_DATABASE_ID": vals.get("CLOUDFLARE_DATABASE_ID") or "",
        "CLOUDFLARE_D1_DATABASE_ID": vals.get("CLOUDFLARE_D1_DATABASE_ID") or "",
        "CLOUDFLARE_D1_TOKEN": vals.get("CLOUDFLARE_API_TOKEN") or "",
        "CLOUDFLARE_API_TOKEN": vals.get("CLOUDFLARE_API_TOKEN") or "",
        "REDIS_TLS": vals.get("REDIS_TLS") or "true",
        "REDIS_HOST": vals.get("REDIS_HOST") or "",
        "REDIS_PORT": vals.get("REDIS_PORT") or "6379",
        "REDIS_PASSWORD": vals.get("REDIS_PASSWORD") or "",
        "REDIS_URL": vals.get("REDIS_URL") or "",
        "OPENAI_API_KEY": vals.get("OPENAI_API_KEY") or "",
        "GEMINI_API_KEY": vals.get("GEMINI_API_KEY") or "",
        "HUNTER_API_KEY": vals.get("HUNTER_API_KEY") or "",
        "ABSTRACT_API_KEY": vals.get("ABSTRACT_API_KEY") or "",
        "SERPER_API_KEY": vals.get("SERPER_API_KEY") or "",
        "RESEND_API_KEY": vals.get("RESEND_API_KEY") or "",
        "RESEND_FROM_EMAIL": vals.get("RESEND_FROM_EMAIL") or "reply@zuxxis.in",
        "NOTIFY_EMAIL": vals.get("NOTIFY_EMAIL") or "",
        "EMAIL_SUBJECT": vals.get("EMAIL_SUBJECT") or "Quick Question for {company_name}",
        "EMAIL_SEND_DELAY": "300",
        "MIN_NEED_SCORE": "20",
        "MIN_EMAIL_CONFIDENCE": "0.50",
    }.items()
    if v
]

with httpx.Client(timeout=60) as c:
    put = c.put(
        f"https://api.render.com/v1/services/{SID}/env-vars",
        headers=rh,
        json=payload,
    )
    print("ENV", put.status_code, len(put.json()) if put.status_code == 200 else put.text[:120])
    dep = c.post(
        f"https://api.render.com/v1/services/{SID}/deploys",
        headers=rh,
        content='{"clearCache":"do_not_clear"}',
    )
    print("DEPLOY", dep.status_code, dep.text[:220])
    dep_id = (dep.json() or {}).get("id") if dep.content else None
    if not dep_id:
        deps = c.get(f"https://api.render.com/v1/services/{SID}/deploys?limit=1", headers=rh).json()
        dep_id = (deps[0].get("deploy") or deps[0]).get("id")
    for i in range(50):
        st = c.get(f"https://api.render.com/v1/services/{SID}/deploys/{dep_id}", headers=rh).json().get("status")
        print("WAIT", i, st)
        if st in {"live", "update_failed", "build_failed", "canceled"}:
            break
        time.sleep(10)
    time.sleep(4)
    ah = {"X-API-Key": vals.get("API_KEY"), "Content-Type": "application/json"}
    base = "https://lead-crapper.onrender.com"
    print("HEALTH", c.get(f"{base}/api/health").text)
    print("EMAIL", c.get(f"{base}/api/email/status").text[:700])
    print("AUTO", c.get(f"{base}/api/auto-scrape/status").text[:500])
    print("RESUME", c.post(f"{base}/api/email/resume", headers=ah).text[:200])
