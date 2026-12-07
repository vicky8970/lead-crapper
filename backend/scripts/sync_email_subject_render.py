"""Set EMAIL_SUBJECT on Render to the fixed Zuxxis outreach subject."""
import os
import sys

import httpx
from dotenv import load_dotenv

SUBJECT = "Need Help With Any Upcoming Development Projects?"

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(os.path.join(os.path.dirname(__file__), "..", "..", ".env"), override=True)

token = (os.getenv("RENDER_API_KEY") or "").strip()
sid = (os.getenv("RENDER_SERVICE_ID") or "srv-dabsk0e7bikc73e5bgq0").strip()
if not token:
    print("RENDER_API_KEY missing")
    sys.exit(1)

headers = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}

with httpx.Client(timeout=120) as c:
    current = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    if current.status_code >= 400:
        print("GET_ENV", current.status_code, current.text[:300])
        sys.exit(1)
    mapping = {}
    for ev in current.json():
        e = ev.get("envVar") or ev
        k = e.get("key")
        if k:
            mapping[k] = e.get("value") or ""
    mapping["EMAIL_SUBJECT"] = SUBJECT
    mapping.setdefault("DB_BACKEND", "d1")
    for key in (
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_D1_DATABASE_ID",
        "CLOUDFLARE_D1_TOKEN",
        "CLOUDFLARE_DATABASE_ID",
    ):
        if os.getenv(key) and not mapping.get(key):
            mapping[key] = os.getenv(key) or ""
    payload = [{"key": k, "value": v} for k, v in sorted(mapping.items())]
    put = c.put(
        f"https://api.render.com/v1/services/{sid}/env-vars",
        headers=headers,
        json=payload,
    )
    print("EMAIL_SUBJECT=", SUBJECT)
    print("ENV_PUT", put.status_code, put.text[:200])
    if put.status_code >= 400:
        sys.exit(1)