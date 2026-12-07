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
NEW_QUERY = "small business owners needing a website developer or website redesign"

payload = [
    {"key": "APP_ENV", "value": "production"},
    {"key": "API_KEY", "value": vals.get("API_KEY") or ""},
    {"key": "CORS_ORIGINS", "value": "*"},
    {"key": "GEO_PRIORITY", "value": vals.get("GEO_PRIORITY") or "global"},
    {"key": "DAILY_TARGET_DEFAULT", "value": vals.get("DAILY_TARGET_DEFAULT") or "25"},
    {"key": "AUTO_EMAIL_SEND", "value": "true"},
    {"key": "DB_BACKEND", "value": "d1"},
    {"key": "CLOUDFLARE_ACCOUNT_ID", "value": vals.get("CLOUDFLARE_ACCOUNT_ID") or ""},
    {"key": "CLOUDFLARE_DATABASE_ID", "value": vals.get("CLOUDFLARE_DATABASE_ID") or ""},
    {"key": "CLOUDFLARE_D1_DATABASE_ID", "value": vals.get("CLOUDFLARE_D1_DATABASE_ID") or ""},
    {"key": "CLOUDFLARE_D1_TOKEN", "value": vals.get("CLOUDFLARE_API_TOKEN") or ""},
    {"key": "CLOUDFLARE_API_TOKEN", "value": vals.get("CLOUDFLARE_API_TOKEN") or ""},
    {"key": "REDIS_TLS", "value": vals.get("REDIS_TLS") or "true"},
    {"key": "REDIS_HOST", "value": vals.get("REDIS_HOST") or ""},
    {"key": "REDIS_PORT", "value": vals.get("REDIS_PORT") or "6379"},
    {"key": "REDIS_PASSWORD", "value": vals.get("REDIS_PASSWORD") or ""},
    {"key": "REDIS_URL", "value": vals.get("REDIS_URL") or ""},
    {"key": "OPENAI_API_KEY", "value": vals.get("OPENAI_API_KEY") or ""},
    {"key": "GEMINI_API_KEY", "value": vals.get("GEMINI_API_KEY") or ""},
    {"key": "HUNTER_API_KEY", "value": vals.get("HUNTER_API_KEY") or ""},
    {"key": "ABSTRACT_API_KEY", "value": vals.get("ABSTRACT_API_KEY") or ""},
    {"key": "SERPER_API_KEY", "value": vals.get("SERPER_API_KEY") or ""},
    {"key": "RESEND_API_KEY", "value": vals.get("RESEND_API_KEY") or ""},
    {"key": "RESEND_FROM_EMAIL", "value": vals.get("RESEND_FROM_EMAIL") or "reply@zuxxis.in"},
    {"key": "NOTIFY_EMAIL", "value": vals.get("NOTIFY_EMAIL") or ""},
    {"key": "EMAIL_SUBJECT", "value": vals.get("EMAIL_SUBJECT") or "Quick Question for {company_name}"},
    {"key": "EMAIL_SEND_DELAY", "value": vals.get("EMAIL_SEND_DELAY") or "300"},
    {"key": "MIN_NEED_SCORE", "value": "25"},
    {"key": "MIN_EMAIL_CONFIDENCE", "value": "0.55"},
]
payload = [p for p in payload if p["value"]]

account = vals.get("CLOUDFLARE_ACCOUNT_ID")
db = vals.get("CLOUDFLARE_D1_DATABASE_ID")
cf = vals.get("CLOUDFLARE_API_TOKEN")
d1_url = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"


async def update_d1():
    async with httpx.AsyncClient(timeout=30) as c:
        for sql, params in [
            ("INSERT OR REPLACE INTO settings (key, value) VALUES ('schedule_query', ?)", [NEW_QUERY]),
            ("INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_email_send', 'true')", None),
        ]:
            body = {"sql": sql}
            if params is not None:
                body["params"] = params
            r = await c.post(d1_url, headers={"Authorization": f"Bearer {cf}"}, json=body)
            print("D1", r.status_code, sql[:50], r.text[:120])


asyncio.run(update_d1())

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
    time.sleep(3)
    print("HEALTH", c.get("https://lead-crapper.onrender.com/api/health").text)
    print("STATUS", c.get("https://lead-crapper.onrender.com/api/email/status").text[:500])
