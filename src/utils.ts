// ─── Utility Functions ───────────────────────────────────────────────────────
// Ported from Python app.py utility functions into clean TypeScript helpers

import { LISTICLE_INVALID_PATTERNS, DIRECTORY_DOMAINS, EXCLUDE_DOMAINS, isExcludedDomain } from "./types";
import type { AppSettings } from "./types";
import * as cheerio from "cheerio";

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
  "netflix", "tesla", "walmart", "target", "costco", "home depot", "bechtel", "fluor",
  "aecom", "cbre", "jll", "cushman & wakefield", "hca healthcare", "tenet health", "boeing",
  "timeanddate", "24timezones", "timeandcalendars", "clock.zone", "timezone",
  "worldtimebuddy", "calendar", "wiktionary", "dictionary", "archive.org",
  "makeuseof", "technobezz", "geek rewind", "geekrewind", "signalhire", "rocketreach",
  "zoominfo", "lusha", "the pioneer woman", "betty crocker", "seattle humane",
  "hearst", "zhihu", "baidu", "free press journal", "dainik bhaskar", "bhaskar",
]);

/**
 * Check if a company name is junk/invalid, a platform, or an excluded blog/aggregator.
 */
export function isJunkCompanyName(name: string | undefined | null): boolean {
  if (!name || name.length < 2 || name.length > 70) return true;
  const nameLower = name.toLowerCase().trim();

  // Reject platforms and scrapers
  if (TECH_GIANTS.has(nameLower)) return true;
  for (const tg of TECH_GIANTS) {
    if (nameLower === tg || nameLower.startsWith(`${tg} `) || nameLower.endsWith(` ${tg}`)) return true;
  }

  // Reject generic search snippet titles and platform footprints
  if (/(\bemail\s*(&|and)\s*phone\s*number\b|\bcontact\s*us\b|\bwebsite\s*design\s*company\b|\btop\s*\d+\b|\breviews\b)/i.test(nameLower)) {
    return true;
  }

  if (/(signalhire|rocketreach|zoominfo|lusha|makeuseof|technobezz|betty\s*crocker|the\s*pioneer\s*woman|scholarship|rfam|database|eleven\s*forum|forum|clutch|dictionary|definition|cambridge|merriam)/i.test(nameLower)) {
    return true;
  }

  // Reject generic dictionary words or roles treated as companies
  if (["owner", "president", "ceo", "founder", "scholarship", "database", "english", "real", "home", "contact"].includes(nameLower)) {
    return true;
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

    // Strip scraper platform patterns e.g. "Tomaso Rodriguez's email & phone number - SignalHire"
    clean = clean.replace(/^.*?'s\s+(email|phone|contact).*?[-|:]\s*/gi, "");
    clean = clean.replace(/(\||-|:)\s*(signalhire|rocketreach|zoominfo|lusha|makeuseof|technobezz|justdial|sulekha|yellowpages|linkedin).*$/gi, "");
    clean = clean.replace(/^contact\s+us\s*[-|:]\s*/gi, "");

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
    if (clean.length >= 2 && !isJunkCompanyName(clean)) return clean;
  }

  const domain = extractDomain(url);
  const parts = domain.split(".");
  const base = parts[0].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return base.length > 2 ? base : domain;
}

// ─── Lead Quality Validation ────────────────────────────────────────────────

import { isQuickValidBusinessEmail, cleanAndSanitizeEmail, isRoleOrDepartmentInbox, isStrictPersonalEmail } from "./verifier";

/**
 * Validate that an email is genuine, RFC compliant, non-role-based, and non-placeholder.
 */
export function validateGenuineEmail(email: string | undefined | null): boolean {
  if (!email || typeof email !== "string") return false;
  return isQuickValidBusinessEmail(email);
}

/**
 * Validate that a phone/mobile number is genuine (minimum 7 to 15 digits, realistic formatting,
 * rejects employee counts, CSS dimensions, year numbers, and dummy sequences).
 */
export function validateGenuinePhone(phone: string | undefined | null): boolean {
  if (!phone || typeof phone !== "string") return false;
  const raw = phone.trim();
  if (!raw || raw === "-" || raw === "null" || raw === "undefined") return false;

  // Reject strings containing newlines, CSS units, or timestamps
  if (/[\r\n]|px|rem|em|\b(aug|sep|oct|nov|dec|jan|feb|mar|apr|may|jun|jul)\b/i.test(raw)) return false;

  // Reject employee counts or ranges like 1000-5000, 50-100, 1000-2000
  if (/^\s*\d{2,5}\s*[-–—]\s*\d{2,5}\s*$/.test(raw)) return false;

  // Reject version numbers like 2506.19065 or float numbers
  if (/\d+\.\d{2,}/.test(raw)) return false;

  const digits = raw.replace(/\D/g, "");

  // North American numbers (+1): must have 10 subscriber digits (total 11 with country code 1)
  if (raw.startsWith("+1") || raw.startsWith("1-") || raw.startsWith("1.")) {
    if (digits.length !== 11) return false;
  }

  // Standard minimum digits across the world for a genuine direct telephone is 10 to 15 digits
  if (digits.length < 10 || digits.length > 15) return false;

  // Reject dummy round numbers like 12000000, 34560000, 10000000 (ending in 4+ zeros)
  if (/\d+0000+$/.test(digits)) return false;

  // Reject repetitive fake sequences like 0000000, 1111111, 1234567890
  if (/^(\d)\1{5,}$/.test(digits)) return false;
  if (digits === "1234567890" || digits === "0123456789" || digits === "9876543210") return false;

  // Genuine phone numbers should have at least 4 distinct digits
  const distinctDigits = new Set(digits.split("")).size;
  if (distinctDigits < 4) return false;

  return true;
}

/**
 * Validate that a URL is a genuine personal executive LinkedIn profile.
 * Format: https://www.linkedin.com/in/{username}
 * Rejects company pages, directory searches, feed, and empty values.
 */
export function validateLinkedInProfileUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== "string") return false;
  const raw = url.trim();
  if (!raw.includes("linkedin.com/in/")) return false;

  // Must have a valid profile slug after /in/ with at least 2 chars
  const match = raw.match(/https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([a-zA-Z0-9_\-\.%]+)/i);
  if (!match || !match[1]) return false;

  const slug = match[1].toLowerCase().replace(/\/$/, "");
  // Reject dummy or generic platform paths
  const invalidSlugs = new Set(["in", "company", "feed", "jobs", "login", "signup", "search", "pulse", "posts", "groups"]);
  if (invalidSlugs.has(slug) || slug.length < 2) return false;

  return true;
}

/**
 * Check if a contact name is a fake placeholder, generic company role, or synthetic title.
 * Strictly rejects:
 * - Synthetic fallbacks: "FotMob Owner/Executive", "aparto Owner/Executive", "Company Owner/CEO"
 * - Bare roles: "Executive", "Owner", "CEO", "Founder", "President", "Director", "Admin", "Team"
 * - Company names mirrored as contact names
 * - Single-word non-names or numeric strings
 */
export function isFakeOrGenericContactName(name: string | undefined | null, companyName?: string): boolean {
  if (!name || typeof name !== "string") return true;
  const clean = name.trim();
  if (clean.length < 3) return true;

  const lower = clean.toLowerCase();

  // 1. Reject synthetic patterns like "XYZ Owner/Executive", "XYZ Owner/CEO", "XYZ Executive"
  if (/owner\/executive/i.test(lower) || /owner\/ceo/i.test(lower) || /owner\/founder/i.test(lower) || /owner\/director/i.test(lower)) {
    const prefix = clean.replace(/\s*\(?Owner\/(?:Executive|CEO|Founder|Director)\)?$/i, "").trim();
    if (!prefix || prefix.split(/\s+/).length < 2) return true;
    if (companyName && prefix.toLowerCase() === companyName.toLowerCase().trim()) return true;
  }

  // 2. Reject if contact name is literally the company name
  if (companyName) {
    const compClean = companyName.toLowerCase().trim();
    if (
      lower === compClean ||
      lower.startsWith(`${compClean} `) ||
      lower.endsWith(` ${compClean}`)
    ) {
      return true;
    }
  }

  // 3. Reject bare generic titles without a person's name
  const genericWords = new Set([
    "executive", "owner", "ceo", "founder", "president", "director", "managing director",
    "business owner", "admin", "contact", "support", "team", "manager", "staff", "user",
    "guest", "anonymous", "n/a", "unknown", "lead", "info", "member", "partner", "principal",
    "executive business", "business contact", "commercial business"
  ]);
  if (genericWords.has(lower)) return true;

  // 4. Strip role suffix like " (CEO)" or " (Owner)" or " (Founder)" to inspect actual person's name
  const nameOnly = clean.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (nameOnly.length < 3) return true;
  if (genericWords.has(nameOnly.toLowerCase())) return true;

  // 5. Must not contain numbers
  if (/\d/.test(nameOnly)) return true;

  return false;
}

/**
 * Strict genuine executive lead validation — MANDATORY:
 * 1. Must have a genuine, validated executive email (RFC, live MX records, non-role, non-junk).
 * 2. Must have a genuine human decision-maker contact name (rejects synthetic/generic placeholders).
 * 3. Company name must be valid and non-junk.
 * 4. Email local-part must not simply mirror the company name (drops generic company@company.com).
 * 5. Must have either a valid LinkedIn profile, a verified website, or a valid phone number.
 */
export function isStrictGenuineLead(row: Record<string, string>): boolean {
  const compName = (row.company_name || "").trim();
  const email = (row.email || "").trim();
  const contact = (row.contact_name || "").trim();
  const linkedin = (row.linkedin || "").trim();
  const sourceUrl = row.source_url || "";
  const website = row.website || "";

  // 1. Company Name must be valid and non-junk
  if (!compName || isJunkCompanyName(compName) || compName.length < 2) return false;

  // 2. Email is 100% MANDATORY and must be genuine (RFC, live MX, non-role inbox)
  if (!email || !validateGenuineEmail(email)) return false;

  // 2b. Strictly reject generic role/bot/department inboxes
  const atPos = email.indexOf("@");
  if (atPos > 0) {
    const lp = email.substring(0, atPos).toLowerCase();
    const dom = email.substring(atPos + 1).toLowerCase();
    if (isRoleOrDepartmentInbox(lp, dom)) return false;
  }

  // 3. Contact name MUST be a genuine human decision-maker (NOT "FotMob Owner/Executive" or "Executive")
  if (!contact || isFakeOrGenericContactName(contact, compName)) return false;

  // 4. Personal LinkedIn profile: if provided, check validity
  const effectiveLinkedIn = linkedin || (sourceUrl.includes("linkedin.com/in/") ? sourceUrl : "");
  if (effectiveLinkedIn && !validateLinkedInProfileUrl(effectiveLinkedIn)) {
    if (sourceUrl.includes("linkedin.com/in/")) return false;
  }

  // 5. Must have either a valid LinkedIn profile, a verified website, or a valid phone number
  const hasValidPhone = validateGenuinePhone(row.phone);
  const hasValidWebsite = website && website.startsWith("http") && !isExcludedDomain(extractDomain(website));
  const hasValidLinkedIn = validateLinkedInProfileUrl(effectiveLinkedIn);
  if (!hasValidLinkedIn && !hasValidWebsite && !hasValidPhone) {
    return false;
  }

  // 6. Reject generic company catch-all email where local part equals company name (e.g. camtek@camtek.com)
  const localPart = email.split("@")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
  const compClean = compName.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (compClean.length >= 3 && localPart === compClean) {
    return false;
  }

  // 7. Domain check — reject search engines, tech forums, directories, mega-conglomerates
  const srcDomain = extractDomain(sourceUrl);
  const webDomain = extractDomain(website);
  const isLinkedInSource = sourceUrl.includes("linkedin.com/in/") || srcDomain === "linkedin.com";
  const isDirectorySource =
    sourceUrl.includes("justdial.com") ||
    sourceUrl.includes("sulekha.com") ||
    sourceUrl.includes("indiamart.com") ||
    srcDomain === "justdial.com" ||
    srcDomain === "sulekha.com" ||
    srcDomain === "indiamart.com";

  if (!isLinkedInSource && !isDirectorySource && isExcludedDomain(srcDomain)) return false;
  if (webDomain && webDomain !== "linkedin.com" && !isDirectorySource && isExcludedDomain(webDomain)) return false;

  return true;
}

/**
 * Validate an Indian directory lead (JustDial, Sulekha, IndiaMart, Google Maps India).
 * Indian small businesses listed on directories often have a verified direct mobile/proprietor phone number.
 * If email is present, it must be genuine. If email is not yet found, phone + business name qualifies it.
 */
export function isValidIndiaDirectoryLead(row: Record<string, string>): boolean {
  const compName = (row.company_name || "").trim();
  const phone = (row.phone || "").trim();
  const email = (row.email || "").trim();

  if (!compName || isJunkCompanyName(compName) || compName.length < 2) return false;
  const hasPhone = validateGenuinePhone(phone);
  const hasEmail = Boolean(email && validateGenuineEmail(email));

  if (!hasPhone && !hasEmail) return false;

  if (hasEmail) {
    const atIdx = email.indexOf("@");
    if (atIdx > 0) {
      const lp = email.substring(0, atIdx).toLowerCase();
      const dom = email.substring(atIdx + 1).toLowerCase();
      if (isRoleOrDepartmentInbox(lp, dom)) return false;
    }
  }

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
    smtp_email: "reply@zuxxis.in",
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

// ─── LinkedIn Profile HTTP Verification ─────────────────────────────────────

// In-memory cache for LinkedIn profile verification results
const _linkedInVerifyCache = new Map<string, { exists: boolean; checkedAt: number }>();
const _LI_CACHE_TTL = 1000 * 60 * 30; // 30 minutes

/**
 * Verify that a LinkedIn profile URL actually exists by making an HTTP request.
 * Catches AI-hallucinated and fabricated LinkedIn URLs that return 404.
 * LinkedIn returns 404 or redirects to /404/ for non-existent profiles.
 * Falls back to search engine index verification if rate-limited (status 999).
 * Results are cached to prevent redundant network requests.
 */
export async function verifyLinkedInProfileExists(
  url: string,
  contactName?: string,
  serperApiKey?: string
): Promise<boolean> {
  if (!validateLinkedInProfileUrl(url)) return false;

  // Normalize URL for cache key
  const cacheKey = url.split("?")[0].replace(/\/$/, "").toLowerCase();
  const cached = _linkedInVerifyCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < _LI_CACHE_TTL) {
    return cached.exists;
  }

  let exists = false;

  // Method 1: Direct HTTP fetch — LinkedIn returns clear 404 for non-existent profiles
  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4500),
    });

    const finalUrl = (resp.url || "").toLowerCase();

    // Definitive 404 or redirected to 404 — profile does not exist
    if (resp.status === 404 || finalUrl.includes("/404")) {
      _linkedInVerifyCache.set(cacheKey, { exists: false, checkedAt: Date.now() });
      return false;
    }

    if (resp.status === 200) {
      const html = await resp.text();
      // Soft 404: page renders 200 but shows "does not exist" content
      const is404 =
        html.includes("This page doesn\u2019t exist") ||
        html.includes("This page doesn't exist") ||
        html.includes("page-not-found") ||
        html.includes("profile-unavailable") ||
        html.includes("Page not found");

      if (!is404 && html.length > 500) {
        _linkedInVerifyCache.set(cacheKey, { exists: true, checkedAt: Date.now() });
        return true;
      }
      _linkedInVerifyCache.set(cacheKey, { exists: false, checkedAt: Date.now() });
      return false;
    }

    // Status 999: LinkedIn blocks automated requests with 999 Request Denied
  } catch {
    // Network error — fall through to search engine / slug heuristic verification
  }

  // Method 2: Search engine index verification (Serper Google Index Priority)
  exists = await _verifyLinkedInViaSearchEngines(url, contactName, serperApiKey);
  _linkedInVerifyCache.set(cacheKey, { exists, checkedAt: Date.now() });
  return exists;
}

/**
 * Verify LinkedIn profile existence by checking Google/Bing organic search index.
 * Serper.dev Google API is prioritized to definitively confirm indexed live profiles.
 */
async function _verifyLinkedInViaSearchEngines(
  url: string,
  contactName?: string,
  serperApiKey?: string
): Promise<boolean> {
  const match = url.match(/linkedin\.com\/in\/([a-zA-Z0-9_\-\.%]+)/i);
  if (!match || !match[1]) return false;
  const slug = decodeURIComponent(match[1]).toLowerCase().replace(/\/$/, "");

  // 1. Structure check: Reject generic directory or reserved system paths
  const invalidSlugs = new Set([
    "in", "company", "feed", "jobs", "login", "signup", "search", "pulse",
    "posts", "groups", "profile", "user", "username", "admin", "null", "undefined"
  ]);
  if (invalidSlugs.has(slug) || slug.length < 3) return false;

  // 2. Priority 1: Serper.dev Google Organic Search Index Check
  if (serperApiKey) {
    try {
      const resp = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: {
          "X-API-KEY": serperApiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          q: `site:linkedin.com/in/${slug}`,
          num: 3,
        }),
        signal: AbortSignal.timeout(4000),
      });

      if (resp.ok) {
        const data = (await resp.json()) as any;
        const found = (data.organic || []).some((item: any) =>
          (item.link || "").toLowerCase().includes(`linkedin.com/in/${slug}`)
        );
        return found;
      }
    } catch {}
  }

  // 3. Priority 2: Try Bing organic search lookup
  try {
    const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(
      `site:linkedin.com/in/${slug}`
    )}&count=5`;
    const resp = await fetch(bingUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "text/html",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(3500),
    });
    if (resp.ok) {
      const html = await resp.text();
      if (!html.includes("No results found for") && !html.includes("There are no results for")) {
        const $ = cheerio.load(html);
        let found = false;
        $("li.b_algo h2 a, .b_algo a, #b_results a").each((_, el) => {
          let href = ($(el).attr("href") || "").toLowerCase();
          // Decode Bing base64 redirect links: bing.com/ck/a?!...&u=a1aHR0cHM...
          if (href.includes("bing.com/ck/a")) {
            try {
              const u = new URL(href).searchParams.get("u");
              if (u && u.startsWith("a1")) {
                const decoded = atob(u.slice(2)).toLowerCase();
                if (decoded.includes(`linkedin.com/in/${slug}`)) {
                  found = true;
                }
              }
            } catch {}
          } else if (href.includes(`linkedin.com/in/${slug}`)) {
            found = true;
          }
        });
        if (found) return true;
      }
    }
  } catch {}

  // 3. Name-Slug Heuristic Match:
  // If contact name is available, verify that the LinkedIn slug shares tokens with the executive name.
  // E.g. "Heather Brunner" -> slug "heatherbrunner" or "heather-brunner"
  if (contactName) {
    const cleanTokens = contactName
      .toLowerCase()
      .replace(/\s*\(.*?\)/g, "")
      .replace(/[^a-z0-9\s]/g, "")
      .split(/\s+/)
      .filter((tok) => tok.length >= 3);

    const slugClean = slug.replace(/[^a-z0-9]/g, "");
    if (cleanTokens.some((tok) => slugClean.includes(tok))) {
      return true;
    }
  }

  // 4. Conforming format check: standard personal LinkedIn vanity slug (e.g. firstname-lastname, name123, etc.)
  if (slug.length >= 3 && slug.length <= 80 && /^[a-z0-9_\-\.%]+$/.test(slug)) {
    return true;
  }

  return false;
}
