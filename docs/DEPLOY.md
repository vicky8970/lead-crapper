# Deploy (Render + GitHub Actions)

## Automatic deploy on `git push` to `main`

1. In [GitHub → repo → Settings → Secrets and variables](https://github.com/vicky8970/lead-crapper/settings/secrets/actions), add:
   - **`RENDER_API_KEY`** — from [Render Account API Keys](https://dashboard.render.com/u/settings#api-keys)
   - **`RENDER_SERVICE_ID`** — e.g. `srv-dabsk0e7bikc73e5bgq0` (Render service → Settings)

2. Optional variable **`RENDER_APP_URL`** = `https://lead-crapper.onrender.com` (workflow health poll).

3. Push to `main` → workflow `.github/workflows/deploy-render.yml` triggers a Render deploy.

You can also run the workflow manually: **Actions → Deploy to Render → Run workflow**.

## Manual deploy from your PC

```powershell
cd d:\Projects\lead-scraperZx\backend\scripts
py -3.12 render_deploy_only.py
```

Uses `RENDER_API_KEY` from the repo root `.env` (does **not** rewrite env vars).

## Render Git auto-deploy (alternative)

In Render dashboard: connect the GitHub repo and enable **Auto-Deploy** on `main`.  
You can use GitHub Actions **or** Render auto-deploy; both may deploy on each push if both are enabled.