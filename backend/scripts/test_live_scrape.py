import json
import sys

import httpx

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

url = (
    "https://lead-crapper.onrender.com/api/scrape/stream"
    "?prompt=construction%20companies%20in%20Dallas%20needing%20website"
    "&target_count=2"
)
saved = 0
with httpx.stream("GET", url, timeout=180.0) as r:
    print("status", r.status_code)
    for line in r.iter_lines():
        if not line or not line.startswith("data:"):
            continue
        raw = line[5:].strip()
        try:
            ev = json.loads(raw)
        except Exception:
            print(raw[:220])
            continue
        t = ev.get("type")
        if t == "log":
            print("LOG", ev.get("message"))
        elif t == "lead":
            saved += 1
            d = ev.get("data") or {}
            print("LEAD", d.get("company_name"), d.get("email"), d.get("need_score"))
        elif t == "done":
            print("DONE", ev.get("message"), ev.get("valid_count"))
            break
        elif t == "error":
            print("ERROR", ev)
            break
print("leads_seen", saved)
