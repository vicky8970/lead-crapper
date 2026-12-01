# LeadScraper AI — Python Stack Decisions

## Hosting & data

| Layer | Choice | Notes |
|---|---|---|
| App host | **Render** (Docker / uvicorn) | Open-source FastAPI service |
| Database | **Cloudflare D1** (prod) + **SQLite** (local) | Same schema; D1 via REST API |
| Queue / cron | **Redis + ARQ** | Replaces CF Cron `*/5 * * * *` |
| Frontend | **Vanilla SPA** (`public/`) | Served by FastAPI static mount |

## Libraries

| Concern | Library | License / limits |
|---|---|---|
| API | FastAPI + uvicorn | MIT |
| HTML parse | BeautifulSoup4 + lxml (+ selectolax) | MIT |
| JS pages | Playwright | Apache-2.0; install browsers separately |
| HTTP | httpx | BSD |
| Email syntax | email-validator | MIT |
| DNS/MX | dnspython + DoH fallback | ISC |
| Jobs | arq + redis | MIT |
| Send | Resend SDK / SMTP | Resend free tier limits apply |
| AI (optional) | Gemini HTTP API | Free tier quota |
| Search (optional) | Serper | Free tier ~2500 queries |

## Product rules (locked)

1. **Geo:** global first, India second.
2. **Quality > volume:** default daily target **25** qualified leads.
3. **Auto-email:** same as TypeScript — enabled by default, cron batches, pause/resume.
4. Email status uses **confidence** (`valid` / `risky` / `invalid` / `unverified`), never fake validity.
5. Need-for-development **scoring** gates storage/send priority.
6. No private LinkedIn scrape, no robots/ToS bypass.

## Env secrets

Never commit real keys. Copy `backend/.env.example` → `backend/.env`.
Rotate any keys that were previously stored in `wrangler.jsonc`.
