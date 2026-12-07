import os
import sys
import time

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

token = os.getenv("RENDER_API_KEY")
api_key = os.getenv("API_KEY")
headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
sid = "srv-dabsk0e7bikc73e5bgq0"
base = "https://lead-crapper.onrender.com"

with httpx.Client(timeout=60) as c:
    for i in range(36):
        deps = c.get(f"https://api.render.com/v1/services/{sid}/deploys?limit=1", headers=headers)
        d = (deps.json()[0].get("deploy") or deps.json()[0]) if deps.status_code == 200 else {}
        status = d.get("status")
        print(f"[{i}] deploy={status} commit={(d.get('commit') or {}).get('id','')[:8]}")
        if status in {"live", "update_failed", "build_failed", "canceled"}:
            break
        time.sleep(10)

    # small settle
    time.sleep(5)
    health = c.get(f"{base}/api/health")
    print("HEALTH", health.status_code, health.text)

    env = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    mapping = {(i.get("envVar") or i).get("key"): (i.get("envVar") or i).get("value") for i in env.json()}
    rk = mapping.get("RESEND_API_KEY") or ""
    print("AUTO", mapping.get("AUTO_EMAIL_SEND"), "DB", mapping.get("DB_BACKEND"), "RESEND", rk[:10], "count", len(mapping))
    probe = c.get("https://api.resend.com/domains", headers={"Authorization": f"Bearer {rk}"})
    print("RESEND_PROBE", probe.status_code, probe.text[:180])

    api_headers = {"X-API-Key": api_key, "Content-Type": "application/json"}
    resume = c.post(f"{base}/api/email/resume", headers=api_headers)
    print("RESUME", resume.status_code, resume.text[:250])
    status_r = c.get(f"{base}/api/email/status")
    print("STATUS", status_r.status_code, status_r.text[:700])
    test = c.post(
        f"{base}/api/email/test-send",
        headers=api_headers,
        json={"company_name": "Zuxxis", "contact_name": "Vicky"},
    )
    print("TEST", test.status_code, test.text[:500])
