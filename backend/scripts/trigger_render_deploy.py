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

with httpx.Client(timeout=60) as c:
    current = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    print("GET_ENV", current.status_code)
    items = current.json() if current.status_code == 200 else []
    mapping = {}
    for ev in items:
        e = ev.get("envVar") or ev
        if e.get("key"):
            mapping[e["key"]] = e.get("value") or ""

    mapping["MIN_NEED_SCORE"] = "20"
    mapping["MIN_EMAIL_CONFIDENCE"] = "0.50"
    mapping["AUTO_EMAIL_SEND"] = "true"

    payload = [{"key": k, "value": v} for k, v in sorted(mapping.items())]
    put = c.put(
        f"https://api.render.com/v1/services/{sid}/env-vars",
        headers=headers,
        json=payload,
    )
    print("ENV_PUT", put.status_code, put.text[:200])

    deploy = c.post(
        f"https://api.render.com/v1/services/{sid}/deploys",
        headers=headers,
        json={"clearCache": "do_not_clear"},
    )
    print("DEPLOY", deploy.status_code, deploy.text[:500])
