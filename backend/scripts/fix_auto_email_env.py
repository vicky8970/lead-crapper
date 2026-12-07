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
    env = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    mapping = {}
    for item in env.json():
        e = item.get("envVar") or item
        if e.get("key"):
            mapping[e["key"]] = e.get("value") or ""

    print("BEFORE_KEYS", sorted(mapping.keys()))
    print("BEFORE_RESEND", (mapping.get("RESEND_API_KEY") or "")[:12])

    # Prefer a newer local key if user updated .env; never blank out Render key
    local_key = (os.getenv("RESEND_API_KEY") or "").strip()
    render_key = (mapping.get("RESEND_API_KEY") or "").strip()
    if local_key and local_key != render_key:
        # Probe local first
        p = c.get(
            "https://api.resend.com/domains",
            headers={"Authorization": f"Bearer {local_key}"},
        )
        print("LOCAL_KEY_PROBE", p.status_code, p.text[:160])
        if p.status_code < 400:
            mapping["RESEND_API_KEY"] = local_key
            print("USING_LOCAL_VALID_KEY")
        else:
            print("LOCAL_KEY_STILL_INVALID_KEEP_RENDER")

    mapping["AUTO_EMAIL_SEND"] = "true"
    mapping["MIN_NEED_SCORE"] = mapping.get("MIN_NEED_SCORE") or "20"
    mapping["MIN_EMAIL_CONFIDENCE"] = mapping.get("MIN_EMAIL_CONFIDENCE") or "0.50"
    mapping["RESEND_FROM_EMAIL"] = mapping.get("RESEND_FROM_EMAIL") or "reply@zuxxis.in"
    mapping["NOTIFY_EMAIL"] = mapping.get("NOTIFY_EMAIL") or "vicky04804@gmail.com"
    mapping["EMAIL_SUBJECT"] = mapping.get("EMAIL_SUBJECT") or "Quick Question for {company_name}"

    put = c.put(
        f"https://api.render.com/v1/services/{sid}/env-vars",
        headers=headers,
        json=[{"key": k, "value": v} for k, v in sorted(mapping.items())],
    )
    print("ENV_PUT", put.status_code)

    env2 = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    mapping2 = {
        (i.get("envVar") or i).get("key"): (i.get("envVar") or i).get("value")
        for i in env2.json()
    }
    print("AFTER_AUTO", mapping2.get("AUTO_EMAIL_SEND"))
    print("AFTER_RESEND", (mapping2.get("RESEND_API_KEY") or "")[:12])

    # Cancel stuck deploy if possible, then redeploy
    deps = c.get(f"https://api.render.com/v1/services/{sid}/deploys?limit=1", headers=headers)
    latest = (deps.json()[0].get("deploy") or deps.json()[0]) if deps.status_code == 200 else {}
    print("LATEST", latest.get("id"), latest.get("status"))
    if latest.get("status") in {"update_in_progress", "build_in_progress"}:
        cancel = c.post(
            f"https://api.render.com/v1/services/{sid}/deploys/{latest.get('id')}/cancel",
            headers=headers,
        )
        print("CANCEL", cancel.status_code, cancel.text[:200])

    deploy = c.post(
        f"https://api.render.com/v1/services/{sid}/deploys",
        headers=headers,
        json={"clearCache": "clear"},
    )
    print("DEPLOY", deploy.status_code, deploy.text[:400])
