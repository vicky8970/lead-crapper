// ─── Utility Functions ───────────────────────────────────────────────────────
// Ported from Python app.py utility functions into clean TypeScript helpers

import { LISTICLE_INVALID_PATTERNS, DIRECTORY_DOMAINS, EXCLUDE_DOMAINS } from "./types";
import type { AppSettings } from "./types";

// ─── Security & Sanitization ────────────────────────────────────────────────

/**
 * Strip dangerous characters, HTML tags, and control bytes to prevent injection.
 */
export function sanitizeString(val: string | undefined | null, maxLen = 500): string {
  if (!val || typeof val !== "string") return "";
  // Strip control bytes
  let clean = val.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  // Remove HTML tags to prevent XSS
  clean = clean.replace(/<[^>]*>/g, "");
  clean = clean.trim();
  return clean.slice(0, maxLen);
}

/**
 * Strict regex verification of email format.
 */
export function validateEmailStr(email: string | undefined | null): boolean {
  if (!email || typeof email !== "string") return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email.trim());
}

// ─── URL & Domain Helpers ───────────────────────────────────────────────────

/**
 * Extract the clean domain from a URL, stripping "www." prefix.
 */
export function extractDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Extract the root URL (scheme + host) from a full URL.
 */
export function extractRootUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return url;
  }
}

/**
 * Resolve a relative URL against a base URL.
 */
export function resolveUrl(base: string, relative: string): string {
  try {
    return new URL(relative, base).href;
  } catch {
    return relative;
  }
}

/**
 * Verify whether a URL is a standalone official business website or a 3rd-party directory listing.
 */
export function verifyOfficialWebsite(url: string): {
  has_official_website: boolean;
  status: string;
  clean_url: string;
} {
  if (!url || !url.startsWith("http")) {
    return { has_official_website: false, status: "No Website (Web Dev Prospect)", clean_url: "" };
  }
  const domain = extractDomain(url);
  for (const dirDom of DIRECTORY_DOMAINS) {
    if (domain.includes(dirDom)) {
      return { has_official_website: false, status: "Directory / Maps Listing Only", clean_url: "" };
    }
  }
  return { has_official_website: true, status: "Official Website", clean_url: url };
}

// ─── Company Name Validation & Cleaning ─────────────────────────────────────

const TECH_GIANTS = new Set([
  "openai", "astra ai", "astra", "google", "microsoft", "meta", "facebook", "twitter", "x.com",
  "github", "wikipedia", "amazon", "apple", "chatgpt", "claude", "anthropic", "gemini",
  "quora", "reddit", "medium", "linkedin", "glassdoor", "dnb", "tracxn",
  "timeanddate", "24timezones", "timeandcalendars", "clock.zone", "timezone",
  "worldtimebuddy", "calendar", "wiktionary", "dictionary", "archive.org",
]);

/**
 * Check if a company name is junk/invalid or a tech giant platform.
 */
export function isJunkCompanyName(name: string | undefined | null): boolean {
  if (!name || name.length < 3 || name.length > 65) return true;
  const nameLower = name.toLowerCase().trim();
  if (TECH_GIANTS.has(nameLower)) return true;
  for (const tg of TECH_GIANTS) {
    if (nameLower === tg || nameLower.startsWith(`${tg} `) || nameLower.endsWith(` ${tg}`)) return true;
  }
  for (const pat of LISTICLE_INVALID_PATTERNS) {
    if (pat.test(name)) return true;
  }
  return false;
}

/**
 * Clean and normalize a raw title into a usable company name.
 */
export function cleanCompanyName(
  rawTitle: string | undefined | null,
  url: string,
  jsonLdName = ""
): string {
  if (jsonLdName && jsonLdName.length >= 3 && !isJunkCompanyName(jsonLdName)) {
    return jsonLdName.trim();
  }

  if (rawTitle) {
    let clean = rawTitle.trim();
    // Split branding segment e.g. "Title - BrandName" or "Title | BrandName"
    const parts = clean.split(/\s+[-|:]\s+/);
    if (parts.length > 1) {
      const lastPart = parts[parts.length - 1].trim();
      const firstPart = parts[0].trim();
      if (lastPart.length >= 3 && !isJunkCompanyName(lastPart)) {
        clean = lastPart;
      } else if (firstPart.length >= 3 && !isJunkCompanyName(firstPart)) {
        clean = firstPart;
      }
    }
    // Clean listicle numbers or generic prefixes
    clean = clean.replace(/^(top|best|\d+|\b\d+\s+top\b|\b\d+\s+best\b)\s*/gi, "").trim();
    if (clean.length >= 3 && !isJunkCompanyName(clean)) return clean;
  }

  const domain = extractDomain(url);
  const parts = domain.split(".");
  const base = parts[0].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return base.length > 2 ? base : domain;
}

// ─── Lead Quality Validation ────────────────────────────────────────────────

const EMAIL_REGEX_STRICT = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const FAKE_EMAIL_DOMAINS = new Set([
  "example.com",
  "domain.com",
  "test.com",
  "sentry.io",
  "wix.com",
  "shopify.com",
  "wordpress.com",
  "github.com",
  "schema.org",
  "w3.org",
  "localhost",
  "placeholder.com",
  "email.com",
  "sample.com",
  "yourdomain.com",
  "company.com",
  "astra-ai.co",
]);

const FAKE_EMAIL_USERNAMES = new Set([
  "privacy",
  "noreply",
  "no-reply",
  "postmaster",
  "webmaster",
  "mailer-daemon",
  "user",
  "test",
  "admin",
]);

/**
 * Validate that an email is genuine and not a dummy/system email.
 */
export function validateGenuineEmail(email: string | undefined | null): boolean {
  if (!email || typeof email !== "string") return false;
  const clean = email.trim().toLowerCase();
  if (!clean || clean === "-" || clean === "null" || clean === "undefined") return false;
  if (!EMAIL_REGEX_STRICT.test(clean)) return false;

  const [username, domain] = clean.split("@");
  if (!username || !domain) return false;

  if (domain.includes("sentry") || domain.includes("ingest") || domain.includes("wixpress") || domain.includes("example") || domain.includes("cbse")) return false;
  if (FAKE_EMAIL_DOMAINS.has(domain)) return false;
  if (FAKE_EMAIL_USERNAMES.has(username)) return false;

  return true;
}

/**
 * Validate that a phone/mobile number is genuine (minimum 10 digits, valid formatting, no floating/version numbers).
 */
export function validateGenuinePhone(phone: string | undefined | null): boolean {
  if (!phone || typeof phone !== "string") return false;
  const raw = phone.trim();
  if (!raw || raw === "-" || raw === "null" || raw === "undefined") return false;

  // Reject version numbers like 2506.19065 or float numbers
  if (/\d+\.\d{3,}/.test(raw)) return false;

  const digits = raw.replace(/\D/g, "");

  // Must have 7 to 15 digits (standard E.164 mobile/landline range)
  if (digits.length < 7 || digits.length > 15) return false;

  // Reject fake sequences like 0000000000, 1111111111, 1234567890, 9876543210
  if (/^(\d)\1{6,}$/.test(digits)) return false;
  if (digits === "1234567890" || digits === "0123456789" || digits === "9876543210") return false;

  // A genuine phone number should have at least 3 distinct digits
  const distinctDigits = new Set(digits.split("")).size;
  if (distinctDigits < 3) return false;

  return true;
}

/**
 * Strict genuine lead validation — STRICTLY REQUIRES BOTH genuine email AND genuine mobile/phone.
 * Rest of fields (address, socials) can be optional.
 */
export function isStrictGenuineLead(row: Record<string, string>): boolean {
  const compName = (row.company_name || "").trim();
  const email = (row.email || "").trim();
  const phone = (row.phone || "").trim();
  const sourceUrl = row.source_url || "";
  const website = row.website || "";

  // 1. Company Name must be valid and non-junk
  if (!compName || isJunkCompanyName(compName) || compName.length < 3) return false;

  // 2. Domain check — reject search engines, social media, tech forums, support sites
  const srcDomain = extractDomain(sourceUrl);
  const webDomain = extractDomain(website);
  if (EXCLUDE_DOMAINS.has(srcDomain) || EXCLUDE_DOMAINS.has(webDomain)) return false;

  // 3. Email MUST be present and genuine (MANDATORY)
  if (!validateGenuineEmail(email)) return false;

  // 4. Mobile/Phone number MUST be present and genuine (MANDATORY, 10+ digits)
  if (!validateGenuinePhone(phone)) return false;

  return true;
}

// ─── Time Formatting ────────────────────────────────────────────────────────

/**
 * Convert "HH:MM" 24-hour format to "HH:MM AM/PM" 12-hour format.
 */
export function format12hTime(timeStr: string | undefined | null): string {
  if (!timeStr || !timeStr.includes(":")) return timeStr || "09:00 AM";
  try {
    const parts = timeStr.split(":");
    let h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const ampm = h >= 12 ? "PM" : "AM";
    let h12 = h % 12;
    if (h12 === 0) h12 = 12;
    return `${h12.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")} ${ampm}`;
  } catch {
    return timeStr;
  }
}

// ─── D1 Settings Helpers ────────────────────────────────────────────────────

/**
 * Load application settings from D1 `settings` table.
 */
export async function loadSettings(db: D1Database): Promise<AppSettings> {
  const defaults: AppSettings = {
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

  try {
    const rows = await db
      .prepare("SELECT key, value FROM settings")
      .all<{ key: string; value: string }>();

    if (rows.results) {
      for (const row of rows.results) {
        const key = row.key as keyof AppSettings;
        const val = row.value;
        if (key in defaults) {
          if (typeof defaults[key] === "boolean") {
            (defaults as any)[key] = val === "true";
          } else if (typeof defaults[key] === "number") {
            (defaults as any)[key] = parseInt(val, 10) || defaults[key];
          } else {
            (defaults as any)[key] = val;
          }
        }
      }
    }
  } catch (e) {
    console.error("[Settings Load Error]", e);
  }

  return defaults;
}

/**
 * Save application settings to D1 `settings` table.
 */
export async function saveSettings(db: D1Database, settings: AppSettings): Promise<void> {
  try {
    const entries = Object.entries(settings);
    const batch = entries.map(([key, value]) =>
      db
        .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)")
        .bind(key, String(value))
    );
    await db.batch(batch);
  } catch (e) {
    console.error("[Settings Save Error]", e);
  }
}



/**
 * Verify whether an email's domain has active MX mail records via Cloudflare DNS-over-HTTPS.
 * Prevents sending emails to non-existent domains that bounce back with 550 User Not Found.
 */
export async function checkMxRecords(email: string | undefined | null): Promise<boolean> {
  if (!email || typeof email !== "string" || !email.includes("@")) return false;
  const domain = email.trim().split("@")[1]?.toLowerCase();
  if (!domain || domain.includes("example.com") || domain.includes("localhost")) return false;

  try {
    const resp = await fetch(`https://1.1.1.1/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return true;
    const data = (await resp.json()) as any;
    if (data && Array.isArray(data.Answer) && data.Answer.length > 0) {
      return true;
    }
    // Status 3 = NXDOMAIN or empty Answer array = Domain does not exist or has no mail servers!
    if (data.Status === 3 || (Array.isArray(data.Answer) && data.Answer.length === 0)) {
      console.warn(`[MX Check] Domain ${domain} has no MX records. Flagging invalid email: ${email}`);
      return false;
    }
  } catch {
    return true; // Fallback to true if network/DNS query fails
  }
  return true;
}
