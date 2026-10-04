// ─── Shared TypeScript Interfaces & Constants ────────────────────────────────

export interface Lead {
  id?: number;
  source_url: string;
  company_name: string;
  contact_name: string;
  email: string;
  phone: string;
  website: string;
  website_status?: string;
  domain?: string;
  address: string;
  linkedin: string;
  twitter: string;
  instagram: string;
  facebook: string;
  score?: number;
  source_prompt?: string;
  raw_json?: string;
  email_sent_at?: string;
  created_at?: string;
}

export interface ParsedLeadData {
  company_name: string;
  contact_name: string;
  email: string;
  phone: string;
  website: string;
  address: string;
  social_media_links: SocialLinks;
}

export interface SocialLinks {
  linkedin: string;
  twitter: string;
  instagram: string;
  facebook: string;
}

export interface AppSettings {
  schedule_enabled: boolean;
  schedule_time: string;
  cron_expression: string;
  schedule_query: string;
  daily_target: number;
  auto_email_send: boolean;
  email_delay_seconds: number;
  last_run_key: string;
  last_run_date: string;
  smtp_email: string;
}

export interface EmailCampaign {
  id: number;
  lead_id: number;
  lead_email: string;
  company_name: string;
  contact_name: string;
  message_id: string;
  subject: string;
  status: string;
  sent_at: string;
  reply_detected_at?: string;
  reply_snippet?: string;
}

export interface SSEEvent {
  type: "log" | "lead" | "done" | "error";
  message?: string;
  data?: Lead;
  valid_count?: number;
}

export interface PromptIntent {
  raw_prompt: string;
  niche: string;
  location: string;
  no_website_intent: boolean;
  justdial_intent: boolean;
  maps_intent: boolean;
  synthesized_queries: string[];
}

// ─── Constants ───────────────────────────────────────────────────────────────

export const FIELDNAMES = [
  "source_url",
  "company_name",
  "contact_name",
  "email",
  "phone",
  "website",
  "website_status",
  "address",
  "linkedin",
  "twitter",
  "instagram",
  "facebook",
  "raw_json",
] as const;

export const EXCLUDE_DOMAINS = new Set([
  "linkedin.com", "facebook.com", "twitter.com", "x.com", "instagram.com", "wikipedia.org",
  "indeed.com", "glassdoor.com", "youtube.com", "upwork.com", "fiverr.com", "google.com",
  "yahoo.com", "bing.com", "duckduckgo.com", "github.com", "microsoft.com", "apple.com",
  "stackoverflow.com", "adobe.com", "amazon.com", "quora.com", "reddit.com", "medium.com",
  "timeanddate.com", "24timezones.com", "timeandcalendars.com", "clock.zone", "timezone.com",
  "worldtimebuddy.com", "calendar.com", "wiktionary.org", "cambridge.org", "merriam-webster.com",
  "dictionary.com", "archive.org", "schema.org", "w3.org", "cloudflare.com", "fastly.com",
  "allrecipes.com", "foodnetwork.com", "thescramble.com", "coursera.org", "udemy.com",
  "edx.org", "sentry.io", "ingest.sentry.io", "pinterest.com", "tiktok.com", "gov.in",
  "cbse.gov.in", "wixpress.com", "shopify.com", "wordpress.com",
]);

export const DIRECTORY_DOMAINS = new Set([
  "justdial.com", "sulekha.com", "yellowpages.com", "yellowpages.co.in",
  "yelp.com", "indiamart.com", "tradeindia.com", "bark.com", "thumbtack.com", "tripadvisor.com",
]);

export const LISTICLE_INVALID_PATTERNS = [
  /\btop\s+\d+/i,
  /\bbest\s+\d+/i,
  /\blist\s+of\b/i,
  /\breport\b/i,
  /\breviews?\b/i,
  /\brankings?\b/i,
  /\bchecking\s+your\b/i,
  /\bjust\s+a\s+moment\b/i,
  /\b403\b/i,
  /\bforbidden\b/i,
  /\bcompanies\s+in\b/i,
  /\bfirms\s+in\b/i,
  /\bagencies\s+in\b/i,
  /\bexcellence\b/i,
  /\bdirectory\b/i,
];

export const TARGET_ROTATION_CITIES = [
  { city: "New York", country: "USA" },
  { city: "London", country: "UK" },
  { city: "Toronto", country: "Canada" },
  { city: "Sydney", country: "Australia" },
  { city: "Dubai", country: "UAE" },
  { city: "Berlin", country: "Germany" },
  { city: "Singapore", country: "Singapore" },
  { city: "Mumbai", country: "India" },
  { city: "Chicago", country: "USA" },
  { city: "Austin", country: "USA" },
];

export const DEFAULT_SETTINGS: AppSettings = {
  schedule_enabled: true,
  schedule_time: "09:00",
  cron_expression: "0 9 * * *",
  schedule_query: "real estate agents in Gurgaon without website",
  daily_target: 100,
  auto_email_send: true,
  email_delay_seconds: 300,
  last_run_key: "",
  last_run_date: "",
  smtp_email: "test004488@gmail.com",
};
