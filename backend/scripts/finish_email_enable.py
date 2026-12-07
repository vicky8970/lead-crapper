import os
import sys
import time

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(r"d:\Projects\lead-scraperZx\.env", override=True)

SID = "srv-dabsk0e7bikc73e5bgq0"
BASE = "https://lead-crapper.onrender.com"
token = os.getenv("RENDER_API_KEY")
api_key = os.getenv("API_KEY")
rh = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}

# Ensure full critical env present
full = {
    "APP_ENV": "production",
    "API_KEY": os.getenv("API_KEY", ""),
    "CORS_ORIGINS": "*",
    "GEO_PRIORITY": os.getenv("GEO_PRIORITY", "global"),
    "DAILY_TARGET_DEFAULT": os.getenv("DAILY_TARGET_DEFAULT", "25"),
    "AUTO_EMAIL_SEND": "true",
    "DB_BACKEND": "d1",
    "CLOUDFLARE_ACCOUNT_ID": os.getenv("CLOUDFLARE_ACCOUNT_ID", ""),
    "CLOUDFLARE_DATABASE_ID": os.getenv("CLOUDFLARE_DATABASE_ID", ""),
    "CLOUDFLARE_D1_DATABASE_ID": os.getenv("CLOUDFLARE_D1_DATABASE_ID", ""),
    "CLOUDFLARE_D1_TOKEN": os.getenv("CLOUDFLARE_API_TOKEN", ""),
    "CLOUDFLARE_API_TOKEN": os.getenv("CLOUDFLARE_API_TOKEN", ""),
    "REDIS_TLS": os.getenv("REDIS_TLS", "true"),
    "REDIS_HOST": os.getenv("REDIS_HOST", ""),
    "REDIS_PORT": os.getenv("REDIS_PORT", "6379"),
    "REDIS_PASSWORD": os.getenv("REDIS_PASSWORD", ""),
    "REDIS_URL": os.getenv("REDIS_URL", ""),
    "OPENAI_API_KEY": os.getenv("OPENAI_API_KEY", ""),
    "GEMINI_API_KEY": os.getenv("GEMINI_API_KEY", ""),
    "HUNTER_API_KEY": os.getenv("HUNTER_API_KEY", ""),
    "ABSTRACT_API_KEY": os.getenv("ABSTRACT_API_KEY", ""),
    "SERPER_API_KEY": os.getenv("SERPER_API_KEY", ""),
    "RESEND_API_KEY": os.getenv("RESEND_API_KEY", ""),
    "RESEND_FROM_EMAIL": os.getenv("RESEND_FROM_EMAIL", "reply@zuxxis.in"),
    "NOTIFY_EMAIL": os.getenv("NOTIFY_EMAIL", ""),
    "EMAIL_SUBJECT": os.getenv("EMAIL_SUBJECT", "Quick Question for {company_name}"),
    "EMAIL_SEND_DELAY": os.getenv("EMAIL_SEND_DELAY", "300"),
    "MIN_NEED_SCORE": "20",
    "MIN_EMAIL_CONFIDENCE": "0.50",
}

with httpx.Client(timeout=60) as c:
    put = c.put(
        f"https://api.render.com/v1/services/{SID}/env-vars",
        headers=rh,
        json=[{"key": k, "value": v} for k, v in sorted(full.items()) if v],
    )
    print("ENV", put.status_code, len(put.json()) if put.status_code == 200 else put.text[:120])

    resp = c.post(
        f"https://api.render.com/v1/services/{SID}/deploys",
        headers=rh,
        json={"clearCache": "do_not_clear"},
    )
    print("DEPLOY_RAW", resp.status_code, resp.text[:300])
    dep = resp.json() if resp.content else {}
    dep_id = dep.get("id")

    if not dep_id:
        deps = c.get(f"https://api.render.com/v1/services/{SID}/deploys?limit=1", headers=rh).json()
        dep_id = (deps[0].get("deploy") or deps[0]).get("id")
        print("FALLBACK_DEP", dep_id)

    for i in range(60):
        d = c.get(f"https://api.render.com/v1/services/{SID}/deploys/{dep_id}", headers=rh).json()
        st = d.get("status")
        print("WAIT", i, st)
        if st in {"live", "update_failed", "build_failed", "canceled"}:
            break
        time.sleep(10)

    time.sleep(4)
    ah = {"X-API-Key": api_key, "Content-Type": "application/json"}
    print("HEALTH", c.get(f"{BASE}/api/health").text)
    print("RESUME", c.post(f"{BASE}/api/email/resume", headers=ah).text[:250])
    print(
        "TEST",
        c.post(
            f"{BASE}/api/email/test-send",
            headers=ah,
            json={"company_name": "Zuxxis", "contact_name": "Vicky"},
        ).text[:450],
    )
    print(
        "DRAIN",
        c.post(
            f"{BASE}/api/email/drain-queue",
            headers=ah,
            json={"batch_size": 5},
        ).text[:900],
    )
    print("STATUS", c.get(f"{BASE}/api/email/status").text[:900])
