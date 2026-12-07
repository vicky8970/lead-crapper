import os
import httpx
from dotenv import load_dotenv

load_dotenv(r"d:\Projects\lead-scraperZx\.env", override=True)
k = (os.getenv("RESEND_API_KEY") or "").strip()
frm = os.getenv("RESEND_FROM_EMAIL") or "reply@zuxxis.in"
to = os.getenv("NOTIFY_EMAIL") or "vicky04804@gmail.com"
print("key_len", len(k), "prefix", k[:10])

with httpx.Client(timeout=30) as c:
    for label, payload in [
        ("plain", {"from": frm, "to": [to], "subject": "probe1", "text": "hi"}),
        ("named", {"from": f"Zuxxis <{frm}>", "to": [to], "subject": "probe2", "text": "hi"}),
    ]:
        r = c.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {k}", "Content-Type": "application/json"},
            json=payload,
        )
        print(label, r.status_code, r.text[:250])

    # Render key
    token = os.getenv("RENDER_API_KEY")
    env = c.get(
        "https://api.render.com/v1/services/srv-dabsk0e7bikc73e5bgq0/env-vars",
        headers={"Authorization": f"Bearer {token}"},
    )
    mapping = {(i.get("envVar") or i).get("key"): (i.get("envVar") or i).get("value") for i in env.json()}
    rk = (mapping.get("RESEND_API_KEY") or "").strip()
    print("render_keys", len(mapping), "auto", mapping.get("AUTO_EMAIL_SEND"), "db", mapping.get("DB_BACKEND"))
    print("render_resend_same", rk == k, "render_prefix", rk[:10])
    if rk and rk != k:
        r = c.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {rk}", "Content-Type": "application/json"},
            json={"from": f"Zuxxis <{frm}>", "to": [to], "subject": "probe-render", "text": "hi"},
        )
        print("render_key_send", r.status_code, r.text[:250])
