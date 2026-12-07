import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(r"d:\Projects\lead-scraperZx\.env", override=True)

SID = "srv-dabsk0e7bikc73e5bgq0"
token = os.getenv("RENDER_API_KEY")
rh = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}

needed = [
    "DB_BACKEND",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_D1_TOKEN",
    "CLOUDFLARE_D1_DATABASE_ID",
    "CLOUDFLARE_DATABASE_ID",
    "RESEND_API_KEY",
    "AUTO_EMAIL_SEND",
    "API_KEY",
]

full = {
    "APP_ENV": "production",
    "API_KEY": os.getenv("API_KEY", ""),
    "CORS_ORIGINS": "*",
    "GEO_PRIORITY": "global",
    "DAILY_TARGET_DEFAULT": "25",
    "AUTO_EMAIL_SEND": "true",
    "DB_BACKEND": "d1",
    "CLOUDFLARE_ACCOUNT_ID": os.getenv("CLOUDFLARE_ACCOUNT_ID", ""),
    "CLOUDFLARE_DATABASE_ID": os.getenv("CLOUDFLARE_DATABASE_ID", ""),
    "CLOUDFLARE_D1_DATABASE_ID": os.getenv("CLOUDFLARE_D1_DATABASE_ID", ""),
    "CLOUDFLARE_D1_TOKEN": os.getenv("CLOUDFLARE_API_TOKEN", ""),
    "CLOUDFLARE_API_TOKEN": os.getenv("CLOUDFLARE_API_TOKEN", ""),
    "REDIS_TLS": "true",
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
    "EMAIL_SEND_DELAY": "300",
    "MIN_NEED_SCORE": "20",
    "MIN_EMAIL_CONFIDENCE": "0.50",
}

with httpx.Client(timeout=60) as c:
    env = c.get(f"https://api.render.com/v1/services/{SID}/env-vars", headers=rh)
    mapping = {
        (i.get("envVar") or i).get("key"): ((i.get("envVar") or i).get("value") or "")
        for i in env.json()
    }
    print("CURRENT")
    for k in needed:
        v = mapping.get(k, "")
        print(f"  {k}={'SET:'+v[:10] if v else 'MISSING'} len={len(v)}")

    # Probe CF token currently on Render
    cf_token = mapping.get("CLOUDFLARE_API_TOKEN") or mapping.get("CLOUDFLARE_D1_TOKEN") or ""
    account = mapping.get("CLOUDFLARE_ACCOUNT_ID") or os.getenv("CLOUDFLARE_ACCOUNT_ID")
    dbid = mapping.get("CLOUDFLARE_D1_DATABASE_ID") or mapping.get("CLOUDFLARE_DATABASE_ID")
    if cf_token and account and dbid:
        q = c.post(
            f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{dbid}/query",
            headers={"Authorization": f"Bearer {cf_token}"},
            json={"sql": "SELECT COUNT(*) AS c FROM email_campaigns WHERE status='sent'"},
        )
        print("D1_PROBE_RENDER_TOKEN", q.status_code, q.text[:250])

    mapping.update(full)
    put = c.put(
        f"https://api.render.com/v1/services/{SID}/env-vars",
        headers=rh,
        json=[{"key": k, "value": v} for k, v in sorted(mapping.items()) if v],
    )
    print("ENV_PUT", put.status_code, len(put.json()) if put.status_code == 200 else 0)

    # Verify after put
    env2 = {
        (i.get("envVar") or i).get("key"): ((i.get("envVar") or i).get("value") or "")
        for i in c.get(f"https://api.render.com/v1/services/{SID}/env-vars", headers=rh).json()
    }
    print("AFTER_ACCOUNT", (env2.get("CLOUDFLARE_ACCOUNT_ID") or "")[:8], "TOKEN_LEN", len(env2.get("CLOUDFLARE_API_TOKEN") or ""))

    dep = c.post(
        f"https://api.render.com/v1/services/{SID}/deploys",
        headers=rh,
        content='{"clearCache":"clear"}',
    )
    print("DEPLOY", dep.status_code, dep.text[:200])
