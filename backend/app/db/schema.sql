-- LeadScraper AI — SQLite / Cloudflare D1 schema (Python migration)
-- Extends original schema with qualification + email confidence fields.

CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_url TEXT,
    company_name TEXT,
    contact_name TEXT,
    email TEXT UNIQUE,
    phone TEXT,
    website TEXT,
    website_status TEXT DEFAULT '',
    domain TEXT DEFAULT '',
    address TEXT,
    linkedin TEXT DEFAULT '',
    twitter TEXT DEFAULT '',
    instagram TEXT DEFAULT '',
    facebook TEXT DEFAULT '',
    score INTEGER DEFAULT 0,
    need_score INTEGER DEFAULT 0,
    need_tags TEXT DEFAULT '',
    industry TEXT DEFAULT '',
    company_size_band TEXT DEFAULT '',
    location TEXT DEFAULT '',
    email_confidence REAL DEFAULT 0,
    verification_status TEXT DEFAULT 'unverified',
    verified_at TEXT DEFAULT '',
    source_prompt TEXT DEFAULT '',
    raw_json TEXT DEFAULT '',
    email_sent_at DATETIME,
    resend_queued_at DATETIME,
    resend_sent_at DATETIME,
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

CREATE TABLE IF NOT EXISTS suppression_list (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    reason TEXT DEFAULT 'unsubscribe',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_leads_need_score ON leads(need_score DESC);
CREATE INDEX IF NOT EXISTS idx_leads_verification ON leads(verification_status);
CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_email ON email_campaigns(lead_email);
CREATE INDEX IF NOT EXISTS idx_suppression_email ON suppression_list(email);

-- Dedicated table for India-focused Business Owner Lead Scraping Agent (/india)
CREATE TABLE IF NOT EXISTS india_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_name TEXT NOT NULL,
    owner_name TEXT DEFAULT '',
    business_category TEXT DEFAULT '',
    contact_number TEXT NOT NULL UNIQUE,
    email TEXT DEFAULT '',
    address TEXT DEFAULT '',
    city TEXT DEFAULT '',
    state TEXT DEFAULT '',
    source_platform TEXT DEFAULT 'Google Maps',
    source_url TEXT NOT NULL,
    website TEXT DEFAULT '',
    need_score INTEGER DEFAULT 0,
    need_tags TEXT DEFAULT '',
    verification_notes TEXT DEFAULT '',
    source_prompt TEXT DEFAULT '',
    raw_json TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_india_leads_created ON india_leads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_india_leads_city ON india_leads(city);
CREATE INDEX IF NOT EXISTS idx_india_leads_category ON india_leads(business_category);
CREATE INDEX IF NOT EXISTS idx_india_leads_score ON india_leads(need_score DESC);

INSERT OR IGNORE INTO settings (key, value) VALUES ('schedule_enabled', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('schedule_time', '09:00');
INSERT OR IGNORE INTO settings (key, value) VALUES ('schedule_query', 'small businesses with outdated websites needing web development');
INSERT OR IGNORE INTO settings (key, value) VALUES ('daily_target', '25');
INSERT OR IGNORE INTO settings (key, value) VALUES ('auto_email_send', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('email_delay_seconds', '300');
INSERT OR IGNORE INTO settings (key, value) VALUES ('last_run_key', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('last_run_date', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('sender_email', 'reply@zuxxis.in');
INSERT OR IGNORE INTO settings (key, value) VALUES ('geo_priority', 'global');
INSERT OR IGNORE INTO settings (key, value) VALUES ('india_schedule_enabled', 'false');
INSERT OR IGNORE INTO settings (key, value) VALUES ('india_schedule_time', '10:00');
INSERT OR IGNORE INTO settings (key, value) VALUES ('india_schedule_query', 'retailers, manufacturers, clinics, hotels and property dealers in India');
INSERT OR IGNORE INTO settings (key, value) VALUES ('india_daily_target', '50');
INSERT OR IGNORE INTO settings (key, value) VALUES ('india_last_run_key', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('india_last_run_date', '');
