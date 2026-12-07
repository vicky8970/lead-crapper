import os
import sys
import time

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv(r"d:\Projects\lead-scraperZx\.env", override=True)

SID = "srv-dabsk0e7bikc73e5bgq0"
BASE = "https://lead-crapper.onrender.com"
token = os.getenv("RENDER_API_KEY")
api_key = os.getenv("API_KEY")
resend_key = (os.getenv("RESEND_API_KEY") or "").strip()
frm = os.getenv("RESEND_FROM_EMAIL") or "reply@zuxxis.in"
to = os.getenv("NOTIFY_EMAIL") or "vicky04804@gmail.com"
rh = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}

print("LOCAL_KEY", resend_key[:12], "LEN", len(resend_key))

with httpx.Client(timeout=60) as c:
    # Prefer working key: local first, else Render
    env = c.get(f"https://api.render.com/v1/services/{SID}/env-vars", headers=rh)
    mapping = {
        (i.get("envVar") or i).get("key"): ((i.get("envVar") or i).get("value") or "")
        for i in env.json()
    }
    render_key = (mapping.get("RESEND_API_KEY") or "").strip()
    print("RENDER_KEY", render_key[:12], "LEN", len(render_key))

    chosen = ""
    for label, key in (("local", resend_key), ("render", render_key)):
        if not key:
            continue
        r = c.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json={
                "from": f"Zuxxis <{frm}>",
                "to": [to],
                "subject": f"LeadScraper key check ({label})",
                "text": "Resend key OK",
            },
        )
        print("PROBE", label, r.status_code, r.text[:180])
        if r.status_code < 400:
            chosen = key
            break

    if not chosen:
        print("NO_VALID_KEY")
        sys.exit(1)

    # Sync chosen key into local .env
    env_path = r"d:\Projects\lead-scraperZx\.env"
    lines = open(env_path, encoding="utf-8").read().splitlines()
    out = []
    found = False
    for line in lines:
        if line.startswith("RESEND_API_KEY="):
            out.append(f"RESEND_API_KEY={chosen}")
            found = True
        else:
            out.append(line)
    if not found:
        out.append(f"RESEND_API_KEY={chosen}")
    open(env_path, "w", encoding="utf-8", newline="\n").write("\n".join(out) + "\n")
    print("LOCAL_SYNCED")

    mapping["RESEND_API_KEY"] = chosen
    mapping["AUTO_EMAIL_SEND"] = "true"
    mapping["MIN_NEED_SCORE"] = mapping.get("MIN_NEED_SCORE") or "20"
    mapping["MIN_EMAIL_CONFIDENCE"] = mapping.get("MIN_EMAIL_CONFIDENCE") or "0.50"
    mapping["RESEND_FROM_EMAIL"] = mapping.get("RESEND_FROM_EMAIL") or frm
    mapping["NOTIFY_EMAIL"] = mapping.get("NOTIFY_EMAIL") or to
    mapping["API_KEY"] = mapping.get("API_KEY") or (api_key or "")
    mapping["DB_BACKEND"] = mapping.get("DB_BACKEND") or "d1"
    mapping["APP_ENV"] = mapping.get("APP_ENV") or "production"

    put = c.put(
        f"https://api.render.com/v1/services/{SID}/env-vars",
        headers=rh,
        json=[{"key": k, "value": v} for k, v in sorted(mapping.items())],
    )
    print("ENV_PUT", put.status_code, "count", len(put.json()) if put.status_code == 200 else 0)

    dep = c.post(
        f"https://api.render.com/v1/services/{SID}/deploys",
        headers=rh,
        json={"clearCache": "do_not_clear"},
    ).json()
    dep_id = dep.get("id")
    print("DEPLOY", dep_id, dep.get("status"))

    for i in range(60):
        st = c.get(
            f"https://api.render.com/v1/services/{SID}/deploys/{dep_id}",
            headers=rh,
        ).json().get("status")
        print("WAIT", i, st)
        if st in {"live", "update_failed", "build_failed", "canceled"}:
            break
        time.sleep(10)

    time.sleep(3)
    ah = {"X-API-Key": api_key, "Content-Type": "application/json"}
    print("HEALTH", c.get(f"{BASE}/api/health").text)
    print("RESUME", c.post(f"{BASE}/api/email/resume", headers=ah).text[:220])
    print(
        "TEST",
        c.post(
            f"{BASE}/api/email/test-send",
            headers=ah,
            json={"company_name": "Zuxxis", "contact_name": "Vicky"},
        ).text[:420],
    )
    print(
        "DRAIN",
        c.post(
            f"{BASE}/api/email/drain-queue",
            headers=ah,
            json={"batch_size": 5},
        ).text[:800],
    )
    print("STATUS", c.get(f"{BASE}/api/email/status").text[:800])
