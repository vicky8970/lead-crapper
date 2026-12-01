import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

gk = os.getenv("GEMINI_API_KEY", "")
body = {
    "contents": [
        {
            "parts": [
                {
                    "text": 'Return ONLY JSON array: [{"company_name":"Acme","email":"a@b.com","phone":"","website":"","contact_name":"Sam","address":"Dallas","linkedin":"","reason_needed":"no website"}]'
                }
            ]
        }
    ]
}
models = [
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
    "gemini-3.1-flash-lite",
    "gemini-3-flash-preview",
    "gemini-3.8-flash",
    "gemini-pro-latest",
    "gemini-2.5-pro",
]
for m in models:
    r = httpx.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={gk}",
        json=body,
        timeout=45,
    )
    print(m, r.status_code, r.text[:160].replace("\n", " "))
