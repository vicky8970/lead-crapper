import os
import sys

import httpx
from dotenv import load_dotenv

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
load_dotenv("../.env", override=True)

sk = os.getenv("SERPER_API_KEY", "")
gk = os.getenv("GEMINI_API_KEY", "")
ok = os.getenv("OPENAI_API_KEY", "")

r = httpx.post(
    "https://google.serper.dev/search",
    headers={"X-API-KEY": sk, "Content-Type": "application/json"},
    json={"q": "construction companies Dallas email", "num": 3},
    timeout=30,
)
print("SERPER", r.status_code, r.text[:220])

r2 = httpx.post(
    f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gk}",
    json={"contents": [{"parts": [{"text": "Say hi"}]}], "timeout": None},
    timeout=45,
)
print("GEMINI", r2.status_code, r2.text[:220])

r3 = httpx.post(
    "https://api.openai.com/v1/chat/completions",
    headers={"Authorization": f"Bearer {ok}"},
    json={
        "model": "gpt-4o-mini",
        "messages": [
            {
                "role": "user",
                "content": 'Return ONLY JSON array: [{"company_name":"Test Co","email":"a@b.com","phone":"","website":"","contact_name":"Sam","address":"Dallas"}]',
            }
        ],
        "temperature": 0,
    },
    timeout=45,
)
print("OPENAI", r3.status_code, r3.text[:300])
