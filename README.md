# Lead Scraper (ScrapeGraphAI + OpenAI)

Self-hosted lead scraper built on the open-source [ScrapeGraphAI](https://github.com/ScrapeGraphAI/Scrapegraph-ai) library. You give it a list of URLs and a prompt describing what a "lead" looks like; it uses OpenAI to read each page and pull out structured contact info into a CSV.

## What's in this folder
```
lead-scraper/
├── scrape_leads.py     ← main script
├── urls.txt            ← list of pages to scrape (edit this)
├── requirements.txt    ← Python dependencies
├── .env.example         ← copy to .env and add your OpenAI key
└── output/leads.csv    ← results land here after running
```

## Setup (one-time)

### 1. Install Python 3.10+
Check with:
```bash
python3 --version
```
If missing, install from https://www.python.org/downloads/

### 2. Unzip this folder and open a terminal in it
```bash
cd lead-scraper
```

### 3. Create a virtual environment (recommended, avoids conflicts)
```bash
python3 -m venv venv

# activate it:
source venv/bin/activate        # macOS/Linux
venv\Scripts\activate           # Windows (cmd/powershell)
```
You should see `(venv)` appear in your terminal prompt.

### 4. Install dependencies
```bash
pip install -r requirements.txt
```

### 5. Install the headless browser (required — ScrapeGraphAI uses Playwright to fetch pages)
```bash
playwright install
```
This downloads Chromium (~200MB), only needed once.

### 6. Add your OpenAI API key
```bash
cp .env.example .env
```
Open `.env` in any text editor and paste your key:
```
OPENAI_API_KEY=sk-...
```
Get a key at https://platform.openai.com/api-keys if you don't have one. You'll need billing enabled on your OpenAI account — this script calls the API per page scraped.

## Running it

### 1. Add target URLs
Open `urls.txt` and put one URL per line — the pages you want leads pulled from (company "Contact" pages, directory listing pages, "About Us" pages, etc. work best).

### 2. Adjust what counts as a "lead" (optional)
In `scrape_leads.py`, edit the `PROMPT` variable to describe exactly what fields you want. It's currently set to pull: company name, contact name, email, phone, website, address, and social links.

### 3. Run
```bash
python scrape_leads.py
```
It'll process each URL one at a time and print progress. Results append to `output/leads.csv` — open it in Excel/Sheets when done.

## Cost & scale notes
- Every URL scraped = one (or more) OpenAI API calls. `gpt-4o-mini` (the default model) is cheap — usually a fraction of a cent per page — but costs add up at high volume. Watch your OpenAI usage dashboard.
- There's a 2-second delay between requests by default (`DELAY_BETWEEN_REQUESTS` in the script) to avoid hammering sites and getting blocked. You can lower it, but going too fast increases the odds a site blocks your IP.
- Scraping is bound by each target site's terms of service and, in some jurisdictions, by data-privacy law around collecting personal contact details — worth checking before scraping at scale, especially for anything you'll resell.
- For JS-heavy sites, `headless: True` in the config already handles rendering via Playwright. Some sites with aggressive anti-bot protection (Cloudflare, etc.) may still block requests — that's outside what this library handles out of the box.

## Troubleshooting
| Problem | Fix |
|---|---|
| `ModuleNotFoundError: scrapegraphai` | You forgot to activate the venv, or `pip install -r requirements.txt` failed — rerun it |
| Browser errors / "Executable doesn't exist" | Run `playwright install` again |
| `OPENAI_API_KEY` error on launch | Check `.env` exists (not still named `.env.example`) and has no quotes around the key |
| Empty fields in CSV | The page may not contain that info, or the prompt needs tuning — check `raw_json` column in the CSV for the model's full raw output |
| Rate limit / 429 errors from OpenAI | Increase `DELAY_BETWEEN_REQUESTS`, or check your OpenAI usage tier limits |

## Switching LLM providers
Don't want to use OpenAI? Edit the `GRAPH_CONFIG["llm"]` block in `scrape_leads.py` — ScrapeGraphAI also supports Groq, Gemini, Azure, and local models via Ollama. See the [original repo](https://github.com/ScrapeGraphAI/Scrapegraph-ai) for config examples.
