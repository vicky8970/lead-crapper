import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

token = os.getenv("RENDER_API_KEY")
headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}

with httpx.Client(timeout=30) as c:
    services = c.get("https://api.render.com/v1/services?limit=50", headers=headers)
    print("SERVICES", services.status_code)
    items = services.json() if services.status_code == 200 else []
    for item in items:
        svc = item.get("service") or item
        name = svc.get("name")
        sid = svc.get("id")
        print("SVC", name, sid, svc.get("type"))
        if not sid:
            continue
        env = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
        print("ENV_STATUS", name, env.status_code)
        if env.status_code != 200:
            print(env.text[:300])
            continue
        for ev in env.json():
            e = ev.get("envVar") or ev
            key = e.get("key")
            if key and ("RESEND" in key or "NOTIFY" in key or "AUTO_EMAIL" in key or "EMAIL" in key):
                val = e.get("value") or ""
                masked = (val[:8] + "..." + val[-4:]) if len(val) > 14 else ("***" if val else "<empty>")
                print(f"  {key}={masked} len={len(val)}")
