import os
import sys
import time

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(os.path.join(os.path.dirname(__file__), "..", "..", ".env"), override=True)

token = os.getenv("RENDER_API_KEY")
headers = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}
sid = "srv-dabsk0e7bikc73e5bgq0"


def get_map(client: httpx.Client) -> dict[str, str]:
    env = client.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    out = {}
    for item in env.json():
        e = item.get("envVar") or item
        if e.get("key"):
            out[e["key"]] = e.get("value") or ""
    return out


env_vars = {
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
    "EMAIL_SUBJECT": os.getenv(
        "EMAIL_SUBJECT", "Need Help With Any Upcoming Development Projects?"
    ),
    "EMAIL_SEND_DELAY": "300",
    "MIN_NEED_SCORE": "20",
    "MIN_EMAIL_CONFIDENCE": "0.50",
}

with httpx.Client(timeout=60) as c:
    before = get_map(c)
    print("BEFORE", len(before), sorted(before.keys()))

    payload = [{"key": k, "value": v} for k, v in sorted(env_vars.items())]
    put = c.put(
        f"https://api.render.com/v1/services/{sid}/env-vars",
        headers=headers,
        json=payload,
    )
    print("PUT", put.status_code, "returned", len(put.json()) if put.status_code == 200 else put.text[:200])
    time.sleep(2)
    after = get_map(c)
    print("AFTER", len(after), sorted(after.keys()))
    print("AUTO", after.get("AUTO_EMAIL_SEND"), "API", bool(after.get("API_KEY")), "DB", after.get("DB_BACKEND"))
    print("RESEND_PREFIX", (after.get("RESEND_API_KEY") or "")[:12])

    # list deploys
    deps = c.get(f"https://api.render.com/v1/services/{sid}/deploys?limit=5", headers=headers)
    for item in deps.json()[:5]:
        d = item.get("deploy") or item
        print("DEP", d.get("id"), d.get("status"), d.get("trigger"), (d.get("commit") or {}).get("id", "")[:8])
