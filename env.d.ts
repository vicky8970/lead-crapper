/// <reference types="@cloudflare/workers-types" />

export interface Env {
  // Cloudflare D1 SQLite database
  DB: D1Database;

  // Cloudflare R2 object storage for lead exports
  LEADS_BUCKET: R2Bucket;

  // Cloudflare Browser Rendering API
  MY_BROWSER: Fetcher;

  // Resend API (Transactional & Notification email)
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  NOTIFY_EMAIL?: string;

  // Legacy SMTP/IMAP (optional)
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_EMAIL?: string;
  SMTP_PASSWORD?: string;
  SMTP_USE_TLS?: string;

  IMAP_HOST?: string;
  IMAP_PORT?: string;
  IMAP_EMAIL?: string;
  IMAP_PASSWORD?: string;

  GEMINI_API_KEY?: string;
  HUNTER_API_KEY?: string;
  ABSTRACT_API_KEY?: string;
  SERPER_API_KEY?: string;

  EMAIL_SEND_DELAY: string;
  EMAIL_SCAN_INTERVAL: string;
  EMAIL_SUBJECT: string;
  EMAIL_VERIFIER_URL?: string;
}

declare module "cloudflare:workers" {
  interface Env extends import("./env").Env {}
}
