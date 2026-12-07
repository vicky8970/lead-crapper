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
    mapping = {}
    for item in env.json():
        e = item.get("envVar") or item
        if e.get("key"):
            mapping[e["key"]] = e.get("value") or ""

    key = mapping.get("RESEND_API_KEY", "")
    print("RENDER_RESEND_PREFIX", key[:12], "LEN", len(key))
    print("LOCAL_RESEND_PREFIX", (os.getenv("RESEND_API_KEY") or "")[:12])
    print("AUTO_EMAIL_SEND", mapping.get("AUTO_EMAIL_SEND"))
    print("MIN_NEED_SCORE", mapping.get("MIN_NEED_SCORE"))

    probe = c.get(
        "https://api.resend.com/domains",
        headers={"Authorization": f"Bearer {key}"},
    )
    print("PROBE_RENDER_KEY", probe.status_code, probe.text[:200])

    local = os.getenv("RESEND_API_KEY") or ""
    if local and local != key:
        probe2 = c.get(
            "https://api.resend.com/domains",
            headers={"Authorization": f"Bearer {local}"},
        )
        print("PROBE_LOCAL_KEY", probe2.status_code, probe2.text[:200])

    deps = c.get(f"https://api.render.com/v1/services/{sid}/deploys?limit=2", headers=headers)
    for item in deps.json()[:2]:
        d = item.get("deploy") or item
        print("DEPLOY", d.get("status"), d.get("id"), (d.get("commit") or {}).get("id", "")[:8])

    health = c.get("https://lead-crapper.onrender.com/api/health")
    print("HEALTH", health.text)
