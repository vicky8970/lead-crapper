import os
import sys
import time

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

token = os.getenv("RENDER_API_KEY")
headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
sid = "srv-dabsk0e7bikc73e5bgq0"
dep = "dep-dc76mas0916s73eojibg"

with httpx.Client(timeout=30) as c:
    for _ in range(40):
        r = c.get(f"https://api.render.com/v1/services/{sid}/deploys/{dep}", headers=headers)
        data = r.json() if r.status_code == 200 else {}
        status = data.get("status") or data.get("deploy", {}).get("status")
        print("STATUS", status)
        if status in {"live", "update_failed", "build_failed", "canceled", "deactivated"}:
            print(data)
            break
        time.sleep(15)
    else:
        print("TIMEOUT")
