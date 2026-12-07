import os
import sys
import json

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
    env = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    items = env.json()
    print("COUNT", len(items))
    keys = sorted(((i.get("envVar") or i).get("key") or "") for i in items)
    print("KEYS", keys)

    # Try single-var update endpoint variants
    for path, body in [
        (f"/v1/services/{sid}/env-vars/AUTO_EMAIL_SEND", {"value": "true"}),
        (f"/v1/services/{sid}/env-vars", [{"key": "AUTO_EMAIL_SEND", "value": "true"}]),
    ]:
        r = c.put("https://api.render.com" + path, headers=headers, json=body)
        print("TRY", path, r.status_code, r.text[:300])

    env2 = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    keys2 = sorted(((i.get("envVar") or i).get("key") or "") for i in env2.json())
    print("KEYS_AFTER", keys2)
    for i in env2.json():
        e = i.get("envVar") or i
        if e.get("key") in {"AUTO_EMAIL_SEND", "API_KEY", "DB_BACKEND", "APP_ENV", "RESEND_API_KEY"}:
            val = e.get("value") or ""
            print("ROW", e.get("key"), val[:20], "len", len(val))

    # Service details
    svc = c.get(f"https://api.render.com/v1/services/{sid}", headers=headers)
    print("SVC", svc.status_code)
    data = svc.json()
    s = data.get("service") or data
    print(json.dumps({
        "name": s.get("name"),
        "repo": s.get("repo"),
        "branch": s.get("branch"),
        "autoDeploy": s.get("autoDeploy"),
        "rootDir": s.get("rootDir"),
        "dockerfilePath": (s.get("serviceDetails") or {}).get("env") if isinstance(s.get("serviceDetails"), dict) else None,
    }, indent=2))
    details = s.get("serviceDetails") or {}
    print("DETAILS_KEYS", list(details.keys()) if isinstance(details, dict) else details)
    print("ENV", details.get("env") if isinstance(details, dict) else None)
    print("DOCKER", details.get("dockerCommand") if isinstance(details, dict) else None)
    print("DOCKERFILE", details.get("dockerfilePath") if isinstance(details, dict) else None)
