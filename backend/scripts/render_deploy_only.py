"""Trigger Render deploy only (does not touch env vars)."""
import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(os.path.join(os.path.dirname(__file__), "..", "..", ".env"), override=True)

token = (os.getenv("RENDER_API_KEY") or "").strip()
sid = (os.getenv("RENDER_SERVICE_ID") or "srv-dabsk0e7bikc73e5bgq0").strip()

if not token:
    print("RENDER_API_KEY missing in .env")
    sys.exit(1)

headers = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}

with httpx.Client(timeout=120) as c:
    r = c.post(
        f"https://api.render.com/v1/services/{sid}/deploys",
        headers=headers,
        json={"clearCache": "do_not_clear"},
    )
    print("DEPLOY", r.status_code, r.text[:800])
    sys.exit(0 if r.status_code < 400 else 1)