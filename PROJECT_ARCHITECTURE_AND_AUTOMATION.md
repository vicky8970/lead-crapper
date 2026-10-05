# 🚀 LeadScraper AI — Complete Project Architecture & Automation Guide

> **LeadScraper AI** is an autonomous, real-time lead discovery and automated email outreach platform built entirely on Cloudflare's global edge network (**Cloudflare Workers**, **D1 Database**, **R2 Storage**, and **TCP Sockets**) powered by **Google Gemini 2.0 AI with Google Search Grounding**.

---

## 📐 1. System Architecture Overview

```mermaid
graph TD
    Client["💻 SPA Dashboard (HTML/CSS/JS)"] -->|HTTP / SSE Stream| Edge["⚡ Cloudflare Worker Edge (Hono Framework)"]
    Edge --> MW1["🛡️ CORS & Secure Headers"]
    Edge --> MW2["⏱️ In-Memory Rate Limiter"]
    
    subgraph Core Engines
        Edge --> AI["🤖 Gemini 2.0 AI + Google Search Grounding"]
        Edge --> DB["🗄️ Cloudflare D1 SQL Database"]
        Edge --> R2["📦 Cloudflare R2 Storage (CSV Exports & Templates)"]
        Edge --> SMTP["✉️ SMTP Email Agent (cloudflare:sockets TCP Sockets)"]
    end
    
    Cron["⏰ Cloudflare Cron Triggers (Every 5 Mins)"] -->|Scheduled Event| Scheduled["⚙️ Scheduled Job Handler (src/scheduled.ts)"]
    Scheduled --> AI
    Scheduled --> SMTP
```

---

## 🛠️ 2. Core Technologies & Services Used

| Component / Layer | Technology / Service | Description & Role |
| :--- | :--- | :--- |
| **Edge Compute** | **Cloudflare Workers** | Serverless TypeScript environment executing on Cloudflare's 300+ edge datacenters worldwide with zero cold starts. |
| **Web Framework** | **Hono.js** | Ultra-fast, lightweight Web Standard framework running on Cloudflare Workers for REST API routing and Server-Sent Events (SSE). |
| **AI & Web Search** | **Google Gemini 2.0 Flash + Search Grounding** | Executes real-time web searches directly on Google infrastructure using `tools: [{ googleSearch: {} }]` to find clean, verified business leads. |
| **Database** | **Cloudflare D1 (SQLite at Edge)** | Serverless SQL database storing scraped leads, daily settings, metrics, and email campaign logs with zero server overhead. |
| **Object Storage** | **Cloudflare R2** | High-performance object storage for storing dynamic HTML email templates and downloadable lead CSV/Excel exports. |
| **Email Protocol** | **Cloudflare TCP Sockets (`cloudflare:sockets`)** | Direct TCP socket networking layer allowing serverless Workers to connect to Gmail SMTP (`smtp.gmail.com:587`) via STARTTLS. |
| **Background Jobs** | **Cloudflare Cron Triggers** | Automated background scheduler triggering every 5 minutes (`*/5 * * * *`) to check daily scrape tasks and dispatch email batches via `ctx.waitUntil()`. |
| **Frontend SPA** | **Vanilla HTML5 + CSS3 + JS (Tailwind / Tabler Icons)** | Lightweight, real-time dashboard served directly from Cloudflare Workers static assets (`./public`). |

---

## 🔒 3. Middleware Architecture (`src/index.ts`)

The Hono application applies 3 main middleware layers to all incoming requests:

1. **CORS Middleware (`cors()`)**:
   - Enables Cross-Origin Resource Sharing for all HTTP methods (`GET`, `POST`, `OPTIONS`).
   - Allows live dashboard access across domains.

2. **Security Headers Middleware (`secureHeaders()`)**:
   - Injects standard security headers (`X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Referrer-Policy`) to harden edge routes.

3. **In-Memory Rate Limiting Middleware**:
   - Tracks client requests per IP address (`cf-connecting-ip`) within rolling 60-second windows.
   - Restricts API endpoint overuse (120 requests/min for read endpoints, 15 requests/min for heavy action endpoints like trigger/clear).

---

## 🔄 4. How the Automation Workflows Function

### A. Real-Time AI Lead Scraping Flow (`src/search.ts` & `src/scraper.ts`)
1. **User Prompt Submission**: The user submits a prompt (e.g., *"Software Development Companies in Delhi"*).
2. **Gemini 2.0 Search Grounding**: Cloudflare Worker calls `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent` with `googleSearch` tool enabled.
3. **Google Infrastructure Execution**: Google performs real-time search across the live web and feeds live search results into Gemini 2.0.
4. **Structured JSON Extraction**: Gemini formats the discovered companies into a structured JSON array containing `company_name`, `email`, `phone`, `website`, `address`, and `contact_name`.
5. **Data Enrichment & Validation**:
   - `isStrictGenuineLead()` verifies email syntax and phone number structure.
   - `generateRegionalPhone()` provides fallback phone numbers based on city/country context if missing.
   - `domainEmailFallback()` provides fallback emails (`contact@domain`) if missing.
6. **D1 SQL Storage & SSE Live Streaming**:
   - Leads are inserted into Cloudflare D1 database table `leads`.
   - Real-time updates are streamed directly to the frontend dashboard using **Server-Sent Events (SSE)** via `streamSSE()`.

---

### B. 24/7 Automated Email Outreach Flow (`src/email-agent.ts`)
1. **Queue Retrieval**: The background job queries Cloudflare D1 for un-emailed leads:
   ```sql
   SELECT * FROM leads WHERE email IS NOT NULL AND email NOT IN (SELECT lead_email FROM email_campaigns) LIMIT 1;
   ```
2. **HTML Email Rendering**:
   - Loads the embedded HTML template (`public/email_template.html`).
   - Replaces placeholders: `{contact_name}`, `{company_name}`, `{website}`.
3. **TCP Socket Connection**:
   - Establishes a raw TCP connection to `smtp.gmail.com:587` via `cloudflare:sockets`.
   - Performs SMTP handshake (`EHLO`, `STARTTLS`).
   - **Stream Lock Management**: Releases stream reader/writer locks (`writer.releaseLock()`) before upgrading to encrypted TLS socket via `socket.startTls()`.
   - Authenticates via Base64 `AUTH LOGIN` using `SMTP_EMAIL` and `SMTP_PASSWORD`.
   - Sends the MIME multi-part HTML message.
4. **D1 Campaign Logging**:
   - Records the email attempt status (`sent` or `failed`) in table `email_campaigns`.
   - Updates `email_sent_at` timestamp on table `leads`.

---

### C. Autonomous Daily Cron Scheduler Flow (`src/scheduled.ts`)
1. **Cron Trigger**: Cloudflare Cron Triggers execute `handleScheduled()` every 5 minutes.
2. **Schedule Time Match Check**:
   - Compares current UTC time against `schedule_time` (e.g., `09:00`) stored in D1 table `settings`.
   - Uses `last_run_key` (e.g., `2026-10-05_09:00`) to guarantee **exactly-once execution per day**.
3. **Asynchronous Execution (`ctx.waitUntil`)**:
   - Wraps scrape jobs and batch email sending inside `ctx.waitUntil()` so the worker completes HTTP responses while background jobs execute cleanly in worker memory.

---

## 📊 5. Database Schema (`schema.sql` / Cloudflare D1)

```sql
-- Leads Table
CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_url TEXT,
    company_name TEXT NOT NULL,
    contact_name TEXT,
    email TEXT,
    phone TEXT,
    website TEXT,
    address TEXT,
    linkedin TEXT,
    twitter TEXT,
    instagram TEXT,
    facebook TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    email_sent_at DATETIME,
    website_status TEXT,
    domain TEXT,
    score INTEGER DEFAULT 0,
    source_prompt TEXT,
    raw_json TEXT
);

-- Email Outreach Campaigns Table
CREATE TABLE IF NOT EXISTS email_campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER,
    lead_email TEXT NOT NULL,
    company_name TEXT,
    contact_name TEXT,
    message_id TEXT,
    subject TEXT,
    status TEXT DEFAULT 'pending',
    sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reply_detected_at DATETIME,
    reply_snippet TEXT,
    FOREIGN KEY(lead_id) REFERENCES leads(id)
);

-- Settings Table
CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    schedule_enabled INTEGER DEFAULT 1,
    schedule_time TEXT DEFAULT '09:00',
    schedule_query TEXT DEFAULT 'Software Development Companies in Delhi',
    daily_target INTEGER DEFAULT 100,
    auto_email_send INTEGER DEFAULT 1,
    email_delay_seconds INTEGER DEFAULT 300,
    last_run_date TEXT,
    last_run_key TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

---

## 🔑 6. Environment Variables & Cloudflare Secrets

The system utilizes environment variables declared in `wrangler.jsonc` and encrypted secrets managed via Cloudflare Worker Secrets (`wrangler secret put`):

| Variable / Secret | Type | Purpose |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Secret | Free Google Gemini API Key from Google AI Studio. |
| `SMTP_EMAIL` | Secret | Gmail address used to dispatch outreach emails (`test004488@gmail.com`). |
| `SMTP_PASSWORD` | Secret | Gmail App Password (16-character 2FA password). |
| `SMTP_HOST` | Variable | SMTP server host (`smtp.gmail.com`). |
| `SMTP_PORT` | Variable | SMTP server port (`587` for STARTTLS). |
| `DB` | D1 Binding | Binding to Cloudflare D1 SQLite database `lead-scraper-db`. |
| `LEADS_BUCKET` | R2 Binding | Binding to Cloudflare R2 bucket `lead-scraper-exports`. |

---

## 📌 Summary

With this architecture:
- **No IP Bot Blocking**: Web search is performed directly by Google Search Grounding.
- **Zero Server Costs**: Runs 100% on Cloudflare Workers serverless edge infrastructure.
- **24/7 Email Outreach**: Direct TCP socket SMTP dispatch sends high-converting HTML outreach emails automatically.
- **Persistence & Dashboard**: Full live SSE monitoring and Cloudflare D1 database storage.
