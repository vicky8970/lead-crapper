import os

import httpx
from dotenv import load_dotenv

load_dotenv("../.env", override=True)
k = os.getenv("RESEND_API_KEY") or ""
print("len", len(k), "repr", repr(k))
r = httpx.get(
    "https://api.resend.com/domains",
    headers={"Authorization": f"Bearer {k.strip()}"},
    timeout=20,
)
print(r.status_code, r.text[:200])
