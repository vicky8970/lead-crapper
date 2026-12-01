# LeadScraper AI — Python Backend

FastAPI service for Render + Cloudflare D1, with local SQLite for development.

## Quick start (local)

```bash
cd backend
python -m venv .venv
# Windows:
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
mkdir data
uvicorn app.main:app --reload --port 8000
```

Open http://127.0.0.1:8000 — SPA is served from `../public`.

Worker (auto-email + daily scrape), in another terminal:

```bash
# Redis must be running (docker compose up redis -d)
arq app.workers.settings_arq.WorkerSettings
```

## Production (Render + Cloudflare D1)

1. Create Cloudflare API token with D1 read/write.
2. On Render, set:
   - `DB_BACKEND=d1`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_D1_DATABASE_ID`
   - `REDIS_URL`, `RESEND_*`, discovery keys, `API_KEY`
3. Deploy using `backend/Dockerfile` (see `render.yaml`).
4. Run the ARQ worker service for cron parity (`*/5` email batches + daily scrape window).

## Locked product rules

- Geo: **global first**, India second
- Auto-email: **same as TypeScript** (enabled by default, pause/resume, drain queue)
- Quality gate: `need_score >= MIN_NEED_SCORE` (default 20) and email confidence before send
- Frontend: vanilla SPA kept
