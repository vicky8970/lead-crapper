import os
import sys
import time

import httpx
from dotenv import dotenv_values

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

vals = dotenv_values(r"d:\Projects\lead-scraperZx\.env")
print("dotenv_account", (vals.get("CLOUDFLARE_ACCOUNT_ID") or "")[:10])
print("dotenv_token_len", len(vals.get("CLOUDFLARE_API_TOKEN") or ""))
print("dotenv_resend", (vals.get("RESEND_API_KEY") or "")[:12])

SID = "srv-dabsk0e7bikc73e5bgq0"
token = vals.get("RENDER_API_KEY")
rh = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}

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
    {"key": "CLOUDFLARE_D1_TOKEN", "value": vals.get("CLOUDFLARE_API_TOKEN") or vals.get("CLOUDFLARE_D1_TOKEN") or ""},
    {"key": "CLOUDFLARE_API_TOKEN", "value": vals.get("CLOUDFLARE_API_TOKEN") or vals.get("CLOUDFLARE_D1_TOKEN") or ""},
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
    {"key": "MIN_NEED_SCORE", "value": "20"},
    {"key": "MIN_EMAIL_CONFIDENCE", "value": "0.50"},
]
payload = [p for p in payload if p["value"]]
print("PAYLOAD_KEYS", [p["key"] for p in payload])
print("HAS_CF_ACCOUNT", any(p["key"] == "CLOUDFLARE_ACCOUNT_ID" for p in payload))

with httpx.Client(timeout=60) as c:
    put = c.put(
        f"https://api.render.com/v1/services/{SID}/env-vars",
        headers=rh,
        json=payload,
    )
    print("PUT", put.status_code)
    got = {
        (i.get("envVar") or i).get("key"): ((i.get("envVar") or i).get("value") or "")
        for i in put.json()
    }
    print("PUT_COUNT", len(got))
    print("PUT_ACCOUNT", got.get("CLOUDFLARE_ACCOUNT_ID", "")[:12])
    print("PUT_TOKEN_LEN", len(got.get("CLOUDFLARE_API_TOKEN", "")))
    print("PUT_RESEND", got.get("RESEND_API_KEY", "")[:12])
    print("PUT_AUTO", got.get("AUTO_EMAIL_SEND"))
    print("PUT_API", bool(got.get("API_KEY")))

    # confirm via GET
    got2 = {
        (i.get("envVar") or i).get("key"): ((i.get("envVar") or i).get("value") or "")
        for i in c.get(f"https://api.render.com/v1/services/{SID}/env-vars", headers=rh).json()
    }
    print("GET_COUNT", len(got2), "ACCOUNT", got2.get("CLOUDFLARE_ACCOUNT_ID", "")[:12], "TOKEN", len(got2.get("CLOUDFLARE_API_TOKEN", "")))

    dep = c.post(
        f"https://api.render.com/v1/services/{SID}/deploys",
        headers=rh,
        content='{"clearCache":"clear"}',
    )
    print("DEPLOY", dep.status_code, dep.text[:220])
    dep_id = (dep.json() or {}).get("id") if dep.content else None
    if not dep_id:
        deps = c.get(f"https://api.render.com/v1/services/{SID}/deploys?limit=1", headers=rh).json()
        dep_id = (deps[0].get("deploy") or deps[0]).get("id")
    for i in range(60):
        st = c.get(f"https://api.render.com/v1/services/{SID}/deploys/{dep_id}", headers=rh).json().get("status")
        print("WAIT", i, st)
        if st in {"live", "update_failed", "build_failed", "canceled"}:
            break
        time.sleep(10)

    time.sleep(4)
    api = vals.get("API_KEY")
    ah = {"X-API-Key": api, "Content-Type": "application/json"}
    base = "https://lead-crapper.onrender.com"
    print("HEALTH", c.get(f"{base}/api/health").text)
    print("RESUME", c.post(f"{base}/api/email/resume", headers=ah).text[:200])
    print("STATUS", c.get(f"{base}/api/email/status").text[:700])
    print(
        "TEST",
        c.post(
            f"{base}/api/email/test-send",
            headers=ah,
            json={"company_name": "Zuxxis", "contact_name": "Vicky"},
        ).text[:350],
    )
    print(
        "DRAIN",
        c.post(
            f"{base}/api/email/drain-queue",
            headers=ah,
            json={"batch_size": 5},
        ).text[:700],
    )
