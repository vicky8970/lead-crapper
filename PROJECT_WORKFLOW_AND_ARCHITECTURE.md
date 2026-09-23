# LeadScraper AI — Complete Project Workflow & Architecture Guide

---

## 📌 Executive Summary

**LeadScraper AI** is an autonomous, AI-powered Lead Generation, Web Scraping, 4-Tier Deduplication, and Email Outreach Automation platform. 

It takes natural language business prompts (e.g. *"Find real estate agents in Miami"*), dynamically translates them into optimized multi-engine search queries, crawls live websites asynchronously using headless Chromium browsers, extracts clean & verified contact details (emails, phone numbers, domain names, social links, company names), deduplicates them against historical databases, streams data in real-time to a modern web dashboard, saves results to Cloudflare D1 database & local spreadsheets (CSV/Excel), and runs 24/7 background automated outreach & reply monitoring.

---

## 🚀 1. Technology Stack & Integrations

### **Backend Framework & Server**
- **Python 3.10+**: Core programming language.
- **FastAPI**: Async Web API framework powering REST endpoints and Server-Sent Events (SSE) live streaming.
- **Uvicorn**: High-performance ASGI server running the FastAPI app.

### **Scraping & Intelligence Engines**
- **DuckDuckGo Search (`duckduckgo_search` / `DDGS`)**: Primary search engine scraping API used for discovering domain URLs and snippets without strict API key limits.
- **Playwright Async (`playwright.async_api`)**: Headless Chromium browser automation engine that executes JavaScript, extracts dynamic DOM elements, bypasses anti-bot scripts, and extracts verified contact details from websites.
- **BeautifulSoup4 (`bs4`)**: High-speed HTML parsing engine for static page content and fallback extraction.
- **Regex (`re`)**: Pattern matching algorithms for phone number normalization, email domain filtering, social profile detection (LinkedIn, Facebook, Instagram, Twitter/X), and junk/dummy data rejection.

### **Storage & Cloud Database**
- **Cloudflare D1 (SQLite REST API)**: Cloud database hosted on Cloudflare's edge network, synced automatically via HTTP REST queries.
- **Local CSV & Excel (`output/leads.csv`, `output/leads.xlsx`)**: Dual local persistence using Python's native `csv` module and `openpyxl`.

### **Email Outreach & Notification Pipeline**
- **GMail SMTP (`smtp.gmail.com:587`)**: Outbound SMTP email agent for automated lead cold emailing.
- **GMail IMAP (`imap.gmail.com:993` SSL)**: Background listener checking `INBOX` every 30 seconds for client replies and notifying the primary user (`vicky04804@gmail.com`).

### **Frontend & UI System**
- **HTML5 & CSS3 Vanilla**: High-performance, zero-framework web dashboard with glassmorphism design system.
- **Tabler Icons (`@tabler/icons-webfont`)**: SVG icon library.
- **Server-Sent Events (`EventSource`)**: Real-time log and live lead streaming directly from python background tasks to the browser UI.

---

## 🏗️ 2. System Architecture Diagram

```
+-----------------------------------------------------------------------------------+
|                                  FRONTEND UI                                      |
|  [ Discover ]     [ Leads ]     [ Auto Scraper ]    [ Email Agent ]  [ Settings ] |
+------------------------------------------+----------------------------------------+
                                           | HTTP / REST / SSE Stream
                                           v
+-----------------------------------------------------------------------------------+
|                                 FASTAPI BACKEND                                   |
|  - REST Endpoints (/api/scrape, /api/settings, /api/leads, /api/email/...)        |
|  - SSE Live Stream Broadcaster (/api/scrape/stream)                               |
|  - 24/7 Background Scheduler Loop (daily_scraper_loop)                           |
+----+-------------------------------------+-----------------------------------+----+
     |                                     |                                   |
     v                                     v                                   v
+------------------------+    +--------------------------+    +---------------------+
|  SCRAPING ENGINE       |    |  EMAIL OUTREACH & IMAP   |    | CLOUDFLARE D1 DB    |
|  - AI Prompt Translator|    |  - Outbound SMTP Agent   |    | - SQLite Edge DB    |
|  - DDGS Search API     |    |  - 30s IMAP Reply Check  |    | - Auto Sync Engine  |
|  - Playwright Crawler  |    |  - Email Alerts          |    +---------------------+
|  - 4-Tier Deduplication|    +--------------------------+               |
+------------------------+                                                 v
     |                                                        +---------------------+
     +------------------------------------------------------->| LOCAL PERSISTENCE   |
                                                              | - output/leads.csv  |
                                                              | - output/leads.xlsx |
                                                              +---------------------+
```

---

## 🔄 3. End-to-End Workflow Breakdown

### **Phase 1: Input & AI Prompt Interpretation**
1. **User Request**: The user enters a search prompt in the UI (e.g. *"Find software companies in New York"* or *"Law firms in London"*).
2. **Dynamic AI Translator (`interpret_lead_prompt`)**:
   - Analyzes keywords, target industry, and geographic location.
   - Generates 3-5 targeted DuckDuckGo search queries.
   - Extracts relevant website keywords and domain filters.

### **Phase 2: Web Search & URL Discovery**
1. **DuckDuckGo Search (`DDGS`)**:
   - Executes search queries concurrently.
   - Collects organic top search result links and snippets.
   - Filters out major generic platforms (e.g., Wikipedia, Facebook root domain, Amazon, Yelp, YellowPages).

### **Phase 3: 4-Tier Smart Deduplication Engine**
Before crawling or recording any lead, the engine checks against 4 persistent in-memory sets initialized at application startup from `output/leads.csv`:
1. **Email Set (`SEEN_EMAILS`)**: Rejects any lead matching an existing email address.
2. **Domain Set (`SEEN_DOMAINS`)**: Prevents duplicate crawling of websites already visited.
3. **Phone Set (`SEEN_PHONES`)**: Filters out matching contact phone numbers.
4. **Company Set (`SEEN_COMPANIES`)**: Rejects duplicate company titles/names.

*Result*: Guarantees that even when running daily automated scrapes, **only fresh, genuine, non-duplicate leads** are captured.

### **Phase 4: Async Playwright Web Crawling & Deep Extraction**
1. **Headless Chromium Browser**:
   - Playwright launches headless browser context with custom User-Agent headers to prevent blocking.
   - Navigates to target website domain with a 15-second timeout limit.
2. **Deep Page Crawl**:
   - Inspects homepage and automatically locates contact pages (`/contact`, `/about`, `/contact-us`).
3. **Data Extraction**:
   - **Emails**: Extracts emails via regex pattern (`[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}`), discarding image placeholders (`.png`, `.jpg`, `.svg`) and junk addresses (`example.com`, `domain.com`).
   - **Phone Numbers**: Normalizes international and local formats.
   - **Social Links**: Detects LinkedIn, Facebook, Instagram, Twitter/X profiles.
   - **Company & Title**: Parses OpenGraph tags (`og:title`, `og:site_name`), `<title>` elements, and `<h1>` headers.
   - **Address & Rating**: Extracts physical addresses and star ratings if present.

### **Phase 5: Lead Scoring & Quality Check**
Every extracted lead receives a score (0 to 100):
- +30 points for verified business email.
- +25 points for phone number.
- +25 points for company name.
- +10 points for address/location.
- +10 points for social media profile links.

Leads with missing core contacts or invalid details are automatically discarded.

### **Phase 6: Real-Time SSE Streaming & Multi-Storage Persistence**
1. **SSE Live Stream**: Sends lead JSON payload to browser UI instantly via `/api/scrape/stream`.
2. **Local Storage**: Appends lead row into `output/leads.csv` and updates `output/leads.xlsx`.
3. **Cloud Sync**: Triggers background REST call to **Cloudflare D1 Database** to insert/upsert the new lead.

---

## ⏰ 4. 24/7 Automated Daily Scheduler Engine

- **Background Daemon (`daily_scraper_loop`)**: Runs continuously inside `app.py`.
- **User Configuration**:
  - Controlled from the **Auto Scraper** / **Settings** UI tab.
  - Allows selecting **Enable/Disable**, **Daily Schedule Run Time** (formatted with AM/PM picker and converted to 24-hour `HH:MM` format), **Target Niche**, and **Max Leads limit**.
  - **Manual Save**: Settings are only saved to `settings.json` when the user clicks **"Save Settings"** (preventing unintended auto-saves on input typing).
- **Execution Safeguards**:
  - Checks time every 2 seconds against local server time (`HH:MM`).
  - Utilizes a **5-minute grace period** window and a **Daily Unique Slot Key** (`YYYY-MM-DD_HH:MM`) to prevent duplicate executions within the same time slot.
  - Automatically triggers `scrape_leads_task` in the background and broadcasts progress to the frontend.

---

## 📧 5. Email Outreach & Reply Listener Pipeline

### **Outbound Campaign Sender**
- Sends customized outreach emails via GMail SMTP using sender credentials (`SENDER_EMAIL` & `SENDER_PASSWORD` configured in `Settings`).
- Tracks sent emails, timestamps, recipient status, and logs campaign records.

### **Inbound IMAP Reply Listener (`email_agent.py`)**
- Connects to GMail IMAP server (`imap.gmail.com:993`) via SSL.
- Checks `INBOX` every **30 seconds** in a background daemon thread.
- **Client Reply Detection**:
  - Filters unread emails where recipient match is found.
  - Parses subject line, body text, and sender address.
- **Personal Email Alert**:
  - When a potential client replies to a lead email, the agent instantly formats and dispatches a high-priority notification to your personal email: **`vicky04804@gmail.com`**.

---

## 💻 6. Frontend Navigation & Module System

The dashboard operates as a unified Single-Page Application (SPA) with full-screen modular navigation:

1. **Discover Leads (`/`)**:
   - Interactive prompt input bar with live AI prompt suggestions.
   - Real-time lead discovery cards & log console.
   - Live stream progress indicator.
2. **Leads Database (`#leads`)**:
   - Filterable, searchable table displaying all saved leads from `output/leads.csv`.
   - Metrics summary (Total Leads, Emails Found, Phones Found, Avg Score).
   - Instant Export buttons (CSV, Excel).
3. **Auto Scraper (`#autoscraper`)**:
   - Automation configuration panel (Daily Time, AM/PM, Target Prompt, Max Leads).
   - Execution status badge (Active vs Stopped).
4. **Email Agent (`#emailagent`)**:
   - SMTP/IMAP status panel.
   - Campaign stats, outreach logs, and reply inbox monitor.
5. **Settings (`#settings`)**:
   - Complete system settings (SMTP Credentials, Cloudflare D1 keys, Scraping parameters).
   - "Save Settings" button with instant notification toast.

---

## ⚙️ 7. Configuration & Environment Variables (`.env`)

```ini
# GMail SMTP & IMAP Config
SENDER_EMAIL=test004488@gmail.com
SENDER_PASSWORD=your_gmail_app_password
NOTIFICATION_EMAIL=vicky04804@gmail.com

# Cloudflare D1 Database Config
CLOUDFLARE_ACCOUNT_ID=your_account_id
CLOUDFLARE_D1_DATABASE_ID=your_d1_database_id
CLOUDFLARE_API_TOKEN=your_api_token

# Scraper Settings
DEFAULT_MAX_LEADS=20
HEADLESS_BROWSER=true
```

---

## 🌐 8. Complete API Reference

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/` | `GET` | Main Web Dashboard UI |
| `/api/scrape/start` | `POST` | Trigger new live scraping job with prompt & max_leads |
| `/api/scrape/stop` | `POST` | Immediately halt ongoing scraping process |
| `/api/scrape/stream` | `GET` | SSE endpoint streaming real-time scraping logs & lead objects |
| `/api/leads` | `GET` | Returns list of all scraped leads from local storage |
| `/api/settings` | `GET` / `POST` | Read or update configuration in `settings.json` |
| `/api/email/send` | `POST` | Send manual or automated cold email to lead |
| `/api/email/logs` | `GET` | Fetch history of email outreach and replies |
| `/api/export/csv` | `GET` | Download `leads.csv` |
| `/api/export/xlsx` | `GET` | Download `leads.xlsx` |

---

## 🛡️ 9. Reliability & Safeguards Built-In

1. **Non-Blocking Immediate Stop**: Stop button terminates Playwright chromium contexts immediately via cancellation tokens.
2. **4-Tier Memory Rejection**: Zero duplicate emails, phone numbers, or domains scraped across multiple runs.
3. **Windows Unicode Fix**: Log statements strip non-encodable emojis (`\u23f0`, etc.) ensuring standard Windows CMD compatibility.
4. **Strict Schedule Retention**: Time settings only save on explicit click of "Save Settings", persisting reliably across page refreshes.
