-- LeadScraper AI — Cloudflare D1 Database Schema
-- Run: npx wrangler d1 execute lead-scraper-db --local --file=./schema.sql

CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_url TEXT,
    company_name TEXT,
    contact_name TEXT,
    email TEXT UNIQUE,
    phone TEXT,
    website TEXT UNIQUE,
    website_status TEXT DEFAULT '',
    domain TEXT DEFAULT '',
    address TEXT,
    linkedin TEXT DEFAULT '',
    twitter TEXT DEFAULT '',
    instagram TEXT DEFAULT '',
    facebook TEXT DEFAULT '',
    score INTEGER DEFAULT 0,
    source_prompt TEXT DEFAULT '',
    raw_json TEXT DEFAULT '',
    email_sent_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER NOT NULL,
    lead_email TEXT NOT NULL,
    company_name TEXT,
    contact_name TEXT,
    message_id TEXT UNIQUE,
    subject TEXT,
    status TEXT DEFAULT 'sent',
    sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reply_detected_at DATETIME,
    reply_snippet TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    lead_email TEXT NOT NULL,
    company_name TEXT,
    subject TEXT,
    body_preview TEXT,
    received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    notified INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS consultations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    whatsapp TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    notes TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Default settings
INSERT OR IGNORE INTO settings (key, value) VALUES ('schedule_enabled', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('schedule_time', '09:00');
INSERT OR IGNORE INTO settings (key, value) VALUES ('schedule_query', 'real estate agents in Gurgaon without website');
INSERT OR IGNORE INTO settings (key, value) VALUES ('daily_target', '100');
INSERT OR IGNORE INTO settings (key, value) VALUES ('auto_email_send', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('email_delay_seconds', '300');
INSERT OR IGNORE INTO settings (key, value) VALUES ('last_run_key', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('last_run_date', '');
INSERT OR REPLACE INTO settings (key, value) VALUES ('sender_email', 'reply@zuxxis.in');
