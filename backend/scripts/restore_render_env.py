import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

token = os.getenv("RENDER_API_KEY")
headers = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}
sid = "srv-dabsk0e7bikc73e5bgq0"

# Full production env (GitHub/Render). RESEND key must be valid — user said they
# updated it on Render; if local is still old, keep placeholder and print warning.
env_vars = {
    "APP_ENV": "production",
    "API_KEY": os.getenv("API_KEY", "lead-crapper-prod-change-me-9f3a2c"),
    "CORS_ORIGINS": "*",
    "GEO_PRIORITY": "global",
    "DAILY_TARGET_DEFAULT": "25",
    "AUTO_EMAIL_SEND": "true",
    "DB_BACKEND": "d1",
    "CLOUDFLARE_ACCOUNT_ID": os.getenv("CLOUDFLARE_ACCOUNT_ID", ""),
    "CLOUDFLARE_DATABASE_ID": os.getenv("CLOUDFLARE_DATABASE_ID", ""),
    "CLOUDFLARE_D1_DATABASE_ID": os.getenv("CLOUDFLARE_D1_DATABASE_ID", ""),
    "CLOUDFLARE_D1_TOKEN": os.getenv("CLOUDFLARE_D1_TOKEN") or os.getenv("CLOUDFLARE_API_TOKEN", ""),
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
    # Probe current Resend key
    key = env_vars["RESEND_API_KEY"]
    probe = c.get(
        "https://api.resend.com/domains",
        headers={"Authorization": f"Bearer {key}"},
    )
    print("RESEND_PROBE", probe.status_code, probe.text[:200])

    payload = [{"key": k, "value": v} for k, v in sorted(env_vars.items()) if v is not None]
    put = c.put(
        f"https://api.render.com/v1/services/{sid}/env-vars",
        headers=headers,
        json=payload,
    )
    print("ENV_PUT", put.status_code)
    restored = put.json() if put.status_code == 200 else []
    keys = sorted(((i.get("envVar") or i).get("key") or "") for i in restored)
    print("RESTORED_COUNT", len(keys))
    print("HAS_API_KEY", "API_KEY" in keys)
    print("HAS_DB_BACKEND", "DB_BACKEND" in keys)
    print("HAS_AUTO", "AUTO_EMAIL_SEND" in keys)
    print("HAS_RESEND", "RESEND_API_KEY" in keys)

    deploy = c.post(
        f"https://api.render.com/v1/services/{sid}/deploys",
        headers=headers,
        json={"clearCache": "clear"},
    )
    print("DEPLOY", deploy.status_code, deploy.text[:350])
