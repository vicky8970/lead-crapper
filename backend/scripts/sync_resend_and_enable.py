import os
import sys
import time

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

token = os.getenv("RENDER_API_KEY")
api_key = os.getenv("API_KEY")
headers = {
    "Authorization": f"Bearer {token}",
    "Accept": "application/json",
    "Content-Type": "application/json",
}
sid = "srv-dabsk0e7bikc73e5bgq0"
base = "https://lead-crapper.onrender.com"

with httpx.Client(timeout=60) as c:
    env = c.get(f"https://api.render.com/v1/services/{sid}/env-vars", headers=headers)
    env.raise_for_status()
    mapping = {}
    for item in env.json():
        e = item.get("envVar") or item
        if e.get("key"):
            mapping[e["key"]] = e.get("value") or ""

    resend_key = mapping.get("RESEND_API_KEY", "")
    print("RESEND_FROM", mapping.get("RESEND_FROM_EMAIL"))
    print("NOTIFY", mapping.get("NOTIFY_EMAIL"))
    print("AUTO_EMAIL_SEND", mapping.get("AUTO_EMAIL_SEND"))
    print("RESEND_KEY_LEN", len(resend_key), "PREFIX", resend_key[:8] if resend_key else "")

    probe = c.get(
        "https://api.resend.com/domains",
        headers={"Authorization": f"Bearer {resend_key}"},
    )
    print("RESEND_PROBE", probe.status_code, probe.text[:250])

    # Keep local .env in sync for debugging (optional write)
    if resend_key and probe.status_code < 400:
        env_path = os.path.abspath("../.env")
        with open(env_path, encoding="utf-8") as f:
            lines = f.read().splitlines()
        out = []
        found = False
        for line in lines:
            if line.startswith("RESEND_API_KEY="):
                out.append(f"RESEND_API_KEY={resend_key}")
                found = True
            else:
                out.append(line)
        if not found:
            out.append(f"RESEND_API_KEY={resend_key}")
        with open(env_path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(out) + "\n")
        print("LOCAL_ENV_UPDATED")

    # Ensure automation flags on Render
    mapping["AUTO_EMAIL_SEND"] = "true"
    mapping["MIN_NEED_SCORE"] = mapping.get("MIN_NEED_SCORE") or "20"
    mapping["MIN_EMAIL_CONFIDENCE"] = mapping.get("MIN_EMAIL_CONFIDENCE") or "0.50"
    put = c.put(
        f"https://api.render.com/v1/services/{sid}/env-vars",
        headers=headers,
        json=[{"key": k, "value": v} for k, v in sorted(mapping.items())],
    )
    print("ENV_PUT", put.status_code)

    # Latest deploys
    deps = c.get(f"https://api.render.com/v1/services/{sid}/deploys?limit=3", headers=headers)
    print("DEPLOYS", deps.status_code)
    for item in (deps.json() if deps.status_code == 200 else [])[:3]:
        d = item.get("deploy") or item
        print(" ", d.get("id"), d.get("status"), (d.get("commit") or {}).get("message", "")[:70])

    # If latest not live, wait a bit
    latest = ((deps.json() or [{}])[0].get("deploy") or (deps.json() or [{}])[0]) if deps.status_code == 200 else {}
    status = latest.get("status")
    dep_id = latest.get("id")
    for _ in range(24):
        if status in {"live", "update_failed", "build_failed", "canceled"}:
            break
        time.sleep(10)
        r = c.get(f"https://api.render.com/v1/services/{sid}/deploys/{dep_id}", headers=headers)
        status = (r.json() or {}).get("status")
        print("WAIT", status)

    # Health + enable + drain
    health = c.get(f"{base}/api/health")
    print("HEALTH", health.status_code, health.text[:200])

    api_headers = {"X-API-Key": api_key, "Content-Type": "application/json"}
    resume = c.post(f"{base}/api/email/resume", headers=api_headers)
    print("RESUME", resume.status_code, resume.text[:300])

    status_r = c.get(f"{base}/api/email/status")
    print("STATUS", status_r.status_code, status_r.text[:600])

    test = c.post(
        f"{base}/api/email/test-send",
        headers=api_headers,
        json={"company_name": "Zuxxis Test", "contact_name": "Vicky"},
    )
    print("TEST_SEND", test.status_code, test.text[:500])

    drain = c.post(
        f"{base}/api/email/drain-queue",
        headers=api_headers,
        json={"batch_size": 5},
    )
    print("DRAIN", drain.status_code, drain.text[:800])

    status2 = c.get(f"{base}/api/email/status")
    print("STATUS_AFTER", status2.status_code, status2.text[:600])
