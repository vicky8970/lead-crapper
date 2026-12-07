import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

token = os.getenv("RENDER_API_KEY")
headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
sid = "srv-dabsk0e7bikc73e5bgq0"

with httpx.Client(timeout=30) as c:
    env = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    for ev in env.json():
        e = ev.get("envVar") or ev
        key = e.get("key") or ""
        val = e.get("value") or ""
        interesting = any(
            x in key.upper()
            for x in ("SMTP", "SENDER", "RESEND", "EMAIL", "NOTIFY", "AUTO", "REDIS", "WORKER")
        )
        if interesting:
            masked = (val[:6] + "..." + val[-3:]) if len(val) > 12 else ("set" if val else "<empty>")
            print(f"{key}={masked} len={len(val)}")
