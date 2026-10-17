// ─── Open-Source Email & Decision Maker Verification Engine ───────────────────
// Self-hostable, 100% free multi-layer pipeline:
// Layer 1: Unicode & HTML artifact sanitization (fixes \u003e, &gt;, etc.)
// Layer 2: Strict RFC syntax validation
// Layer 3: Placeholder / dummy / example email detection
// Layer 4: Role-based / department inbox detection (purges support@, info@, etc.)
// Layer 5: Disposable / temporary email blacklist
// Layer 6: Real-time DNS MX record verification (via Cloudflare DoH & Google DoH)
// Layer 7: Self-hosted Docker verifier bridge (umuterturk/email-verifier, reacherhq)

export interface VerificationResult {
  is_valid: boolean;
  email: string;
  clean_email: string;
  is_role_based: boolean;
  is_disposable: boolean;
  is_placeholder: boolean;
  has_mx: boolean;
  reason?: string;
}

// ─── Blacklists & Signatures ────────────────────────────────────────────────

// Dummy / placeholder local-parts (developers, templates, test data)
const PLACEHOLDER_USERNAMES = new Set([
  "username",
  "user",
  "yourname",
  "name",
  "john.doe",
  "janedoe",
  "jane",
  "john",
  "dummy",
  "sample",
  "test",
  "testing",
  "example",
  "demo",
  "placeholder",
  "email",
  "mail",
  "youremail",
  "first.last",
  "author",
  "someone",
  "nobody",
  "asdf",
  "qwerty",
  "fake",
  "temp",
  "myemail",
  "admin",
  "root",
]);

// Dummy / placeholder domains
const PLACEHOLDER_DOMAINS = new Set([
  "website.com",
  "example.com",
  "example.org",
  "example.net",
  "yourdomain.com",
  "domain.com",
  "mysite.com",
  "company.com",
  "sample.com",
  "test.com",
  "test.org",
  "localhost",
  "placeholder.com",
  "sentry.io",
  "wixpress.com",
  "shopify.com",
  "wordpress.com",
  "github.com",
  "schema.org",
  "w3.org",
  "cloudflare.com",
  "fastly.com",
]);

// Contact finding platforms & directories (never scrape the platform's own inbox!)
const SCRAPER_PLATFORM_DOMAINS = new Set([
  "signalhire.com",
  "rocketreach.co",
  "zoominfo.com",
  "lusha.com",
  "apollo.io",
  "hunter.io",
  "contactout.com",
  "swordfish.ai",
  "kaspr.io",
  "seamless.ai",
  "lead411.com",
  "upcall.com",
  "leadfeeder.com",
  "cognism.com",
  "aeroleads.com",
  "skrapp.io",
  "anymailfinder.com",
  "clearbit.com",
  "voilanorbert.com",
  "findthatlead.com",
  "snov.io",
  "crunchbase.com",
]);

// Generic role-based / department inboxes (Owner/CEO outreach MUST drop these)
const ROLE_BASED_LOCAL_PARTS = new Set([
  "support",
  "help",
  "info",
  "contact",
  "contacts",
  "sales",
  "billing",
  "office",
  "hello",
  "hi",
  "enquiry",
  "enquiries",
  "inquiry",
  "inquiries",
  "team",
  "admin",
  "administrator",
  "service",
  "services",
  "customercare",
  "care",
  "clientcare",
  "marketing",
  "press",
  "media",
  "kitchen",
  "tpwkitchen",
  "privacy",
  "legal",
  "security",
  "careers",
  "jobs",
  "hr",
  "recruiting",
  "recruitment",
  "compliance",
  "abuse",
  "noc",
  "hostmaster",
  "postmaster",
  "webmaster",
  "mailer-daemon",
  "noreply",
  "no-reply",
  "donotreply",
  "invoicing",
  "accounts",
  "finance",
  "order",
  "orders",
  "reservations",
  "booking",
  "bookings",
  "reception",
  "frontdesk",
  "general",
  "inbox",
  "feedback",
  "newsletter",
  "news",
  "editorial",
  "editor",
  "desk",
  "tech",
  "dev",
  "developer",
  "api",
  "corp",
  "operations",
  "logistics",
  "atencionpublico",
  "jubao",
  "kefu",
  "queries",
  "concierge",
  "submissions",
  "advertise",
  "advertising",
  "sponsor",
  "sponsorship",
  "feedback",
]);

/**
 * Check if a local-part or domain corresponds to a role-based or department inbox.
 * Catches compound tokens like customersupport@, custserv@, conf@, webinar@, etc.
 */
export function isRoleOrDepartmentInbox(localPart: string, domain: string): boolean {
  const lp = localPart.toLowerCase().trim();
  const dom = domain.toLowerCase().trim();

  // 1. Exact match in role keywords
  if (ROLE_BASED_LOCAL_PARTS.has(lp)) return true;

  // 2. Reject non-commercial, academic, educational, or government domains
  if (
    dom.endsWith(".ac.uk") ||
    dom.endsWith(".edu") ||
    dom.includes(".edu.") ||
    dom.endsWith(".gov") ||
    dom.endsWith(".gov.in") ||
    dom.includes(".gov.") ||
    dom.endsWith(".nic.in") ||
    dom.endsWith(".mil")
  ) {
    return true;
  }

  // 3. Substring matching for department and role inboxes (e.g. rfam-help, web-support, ithelp, helpdesk)
  const roleSubstrings = [
    "help",
    "support",
    "service",
    "admin",
    "office",
    "info",
    "contact",
    "billing",
    "invoice",
    "sales",
    "feedback",
    "inquir",
    "enquir",
    "customercare",
    "clientcare",
    "frontdesk",
    "reception",
    "scholarship",
  ];

  for (const sub of roleSubstrings) {
    if (
      lp === sub ||
      lp.startsWith(`${sub}-`) ||
      lp.startsWith(`${sub}_`) ||
      lp.startsWith(`${sub}.`) ||
      lp.endsWith(`-${sub}`) ||
      lp.endsWith(`_${sub}`) ||
      lp.endsWith(`.${sub}`) ||
      lp.includes(`${sub}desk`) ||
      lp.includes(`${sub}care`) ||
      lp.includes(`customer${sub}`) ||
      lp.includes(`client${sub}`)
    ) {
      return true;
    }
  }

  // Compound role words without hyphens
  const compoundPatterns = [
    /customersupport/i,
    /custserv/i,
    /clientcare/i,
    /helpdesk/i,
    /support/i,
    /service(s)?$/i,
    /^(member|membership)/i,
    /^(conf|conference)/i,
    /^(event|events|webinar)/i,
    /^(donation|volunteer)/i,
    /^(inquir|enquir)/i,
    /^(guest|visitor)/i,
    /^(billing|invoice|account)/i,
    /help/i, // Broadly catches rfam-help, helpdesk, ithelp
  ];

  if (compoundPatterns.some((pat) => pat.test(lp))) return true;

  // Prefixes
  const rolePrefixes = [
    "info-", "contact-", "sales-", "support-", "help-",
    "team-", "office-", "care-", "customer-", "service-"
  ];
  if (rolePrefixes.some((p) => lp.startsWith(p))) return true;

  // Educational or non-profit association conference / registration emails
  if ((dom.endsWith(".org") || dom.endsWith(".edu")) && (lp.includes("conf") || lp.includes("reg") || lp.includes("info"))) {
    return true;
  }

  return false;
}

// Disposable temporary email domains
const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "10minutemail.com",
  "guerrillamail.com",
  "tempmail.com",
  "trashmail.com",
  "yopmail.com",
  "sharklasers.com",
  "getairmail.com",
  "temp-mail.org",
  "dispostable.com",
  "fakemailgenerator.com",
  "throwawaymail.com",
  "burnermail.io",
  "crazymailing.com",
  "inboxkitten.com",
  "nada.ltd",
  "mohmal.com",
]);

// Free email providers (for strict B2B executive checks)
const FREE_EMAIL_PROVIDERS = new Set([
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "aol.com",
  "icloud.com",
  "proton.me",
  "protonmail.com",
  "zoho.com",
  "mail.com",
  "gmx.com",
]);

// In-memory DNS MX cache: domain -> { hasMx: boolean, checkedAt: number }
const MX_CACHE = new Map<string, { hasMx: boolean; checkedAt: number }>();
const MX_CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

// ─── String & Unicode Cleaning ──────────────────────────────────────────────

/**
 * Clean dirty unicode artifacts, HTML escape sequences, angle brackets, and quotes.
 * Fixes: "u003esupport@technobezz.com", "<jane@gmail.com>", "\"test@corp.com\""
 */
export function cleanAndSanitizeEmail(rawEmail: string | undefined | null): string {
  if (!rawEmail || typeof rawEmail !== "string") return "";

  let cleaned = rawEmail.trim();

  // Strip mailto: prefix
  cleaned = cleaned.replace(/^mailto:/i, "");

  // Unescape common unicode / HTML artifacts
  cleaned = cleaned.replace(/^\\u003[ec]/gi, ""); // \u003e or \u003c
  cleaned = cleaned.replace(/^u003[ec]/gi, "");   // unparsed unicode string like u003e
  cleaned = cleaned.replace(/&gt;/gi, "");
  cleaned = cleaned.replace(/&lt;/gi, "");
  cleaned = cleaned.replace(/&quot;/gi, "");
  cleaned = cleaned.replace(/&#x3[ec];/gi, "");

  // Strip wrapping characters: <>, "", '', (), [], {}
  cleaned = cleaned.replace(/^[<"'\(\[\{]+/, "").replace(/[>"'\)\]\},;:]+$/, "");

  // Remove whitespace
  cleaned = cleaned.replace(/\s+/g, "");

  return cleaned.toLowerCase();
}

// ─── Real-Time DNS MX Verification (DNS-over-HTTPS) ─────────────────────────

/**
 * Real-time MX lookup using Cloudflare DoH with Google DoH fallback.
 * Checks whether the domain has registered mail servers that accept incoming mail.
 */
export async function verifyDomainMx(domain: string): Promise<boolean> {
  const dom = domain.toLowerCase().trim();
  if (!dom || dom.includes("localhost") || dom.endsWith(".local")) return false;

  // Check cache
  const cached = MX_CACHE.get(dom);
  if (cached && Date.now() - cached.checkedAt < MX_CACHE_TTL_MS) {
    return cached.hasMx;
  }

  // 1. Query Cloudflare DoH (ultra-fast, zero-dependency)
  try {
    const cfUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(dom)}&type=MX`;
    const resp = await fetch(cfUrl, {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(3500),
    });

    if (resp.ok) {
      const data = (await resp.json()) as any;
      const hasMx = Array.isArray(data.Answer) && data.Answer.some((a: any) => a.type === 15);
      if (hasMx) {
        MX_CACHE.set(dom, { hasMx: true, checkedAt: Date.now() });
        return true;
      }
      // Status 3 = NXDOMAIN (domain doesn't exist)
      if (data.Status === 3 || (Array.isArray(data.Answer) && data.Answer.length === 0)) {
        MX_CACHE.set(dom, { hasMx: false, checkedAt: Date.now() });
        return false;
      }
    }
  } catch {
    // Try Google DoH fallback
  }

  // 2. Fallback to Google DoH
  try {
    const googleUrl = `https://dns.google/resolve?name=${encodeURIComponent(dom)}&type=MX`;
    const resp = await fetch(googleUrl, {
      signal: AbortSignal.timeout(3500),
    });

    if (resp.ok) {
      const data = (await resp.json()) as any;
      const hasMx = Array.isArray(data.Answer) && data.Answer.some((a: any) => a.type === 15);
      MX_CACHE.set(dom, { hasMx, checkedAt: Date.now() });
      return hasMx;
    }
  } catch {
    // If both DoH lookups fail due to offline network, return false for unverified domains
    return false;
  }

  return false;
}

// ─── External Self-Hosted Docker Verifier Bridge ────────────────────────────

/**
 * Optional integration with self-hosted umuterturk/email-verifier or reacherhq.
 * If EMAIL_VERIFIER_URL is configured, queries the local Docker instance.
 */
async function queryExternalVerifier(
  email: string,
  verifierUrl: string
): Promise<{ checked: boolean; is_valid?: boolean; mailbox_exists?: boolean }> {
  try {
    const resp = await fetch(verifierUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(4000),
    });

    if (resp.ok) {
      const data = (await resp.json()) as any;
      // Normalizes umuterturk/email-verifier or check-if-email-exists formats
      const isValid = data.is_valid ?? (data.reachable ? data.reachable === "safe" : data.status === "valid");
      const mailboxExists = data.mailbox_exists ?? (data.smtp?.reachable ?? true);
      return { checked: true, is_valid: Boolean(isValid), mailbox_exists: Boolean(mailboxExists) };
    }
  } catch {
    // Container offline or unreachable -> fallback to native DoH verification
  }
  return { checked: false };
}

// ─── External Hunter.io API Integration ─────────────────────────────────────

/**
 * Verify email deliverability using official Hunter.io Email Verifier API.
 */
export async function verifyEmailWithHunter(
  email: string,
  apiKey: string
): Promise<{ checked: boolean; is_valid: boolean; score?: number; reason?: string }> {
  if (!apiKey || !email) return { checked: false, is_valid: false };

  try {
    const url = `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${apiKey}`;
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(5000),
    });

    if (resp.ok) {
      const json = (await resp.json()) as any;
      const data = json?.data;
      if (data) {
        const status = data.status; // "valid", "invalid", "accept_all", "webmail", "disposable"
        const score = data.score ?? 0;
        const isDeliverable = status === "valid" || (status === "webmail" && score >= 70);
        const reason = !isDeliverable ? `Hunter verification: ${status} (deliverability score: ${score})` : undefined;
        return {
          checked: true,
          is_valid: isDeliverable,
          score,
          reason,
        };
      }
    }
  } catch (err) {
    console.warn(`[Hunter Verifier API Error] ${err}`);
  }

  return { checked: false, is_valid: false };
}

/**
 * Find verified corporate email for executive using Hunter.io Email Finder API.
 */
export async function findExecutiveEmailWithHunter(
  company: string,
  domain: string,
  fullName: string,
  apiKey: string
): Promise<{ email?: string; score?: number; position?: string } | null> {
  if (!apiKey || (!domain && !company) || !fullName) return null;

  try {
    const params = new URLSearchParams({ api_key: apiKey });
    if (domain) params.set("domain", domain);
    if (company) params.set("company", company);
    params.set("full_name", fullName);

    const url = `https://api.hunter.io/v2/email-finder?${params.toString()}`;
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(5000),
    });

    if (resp.ok) {
      const json = (await resp.json()) as any;
      const data = json?.data;
      if (data && data.email && (data.verification?.status === "valid" || data.score >= 70)) {
        return {
          email: data.email,
          score: data.score,
          position: data.position,
        };
      }
    }
  } catch (err) {
    console.warn(`[Hunter Finder API Error] ${err}`);
  }

  return null;
}

export interface HunterExecutiveLead {
  contact_name: string;
  position: string;
  email: string;
  confidence: number;
  linkedin: string;
  phone?: string;
}

/**
 * Fetch executive decision-makers (Owner, President, CEO, Founder) directly from Hunter.io Domain Search API.
 * Automatically extracts their personal LinkedIn profile URLs and direct verified business emails.
 */
export async function fetchHunterExecutiveLeads(
  domain: string,
  apiKey: string,
  roleFilters: string[] = ["owner", "president", "ceo", "founder", "director", "partner", "principal", "managing director"]
): Promise<HunterExecutiveLead[]> {
  if (!domain || !apiKey) return [];
  try {
    const cleanDom = domain.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, "").split("/")[0];
    const url = `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(cleanDom)}&seniority=executive&limit=10&api_key=${apiKey}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!resp.ok) return [];

    const json = (await resp.json()) as any;
    const emails = json?.data?.emails || [];
    const results: HunterExecutiveLead[] = [];

    for (const item of emails) {
      const email = item.value;
      if (!email || !item.first_name) continue;

      const position = (item.position || "").trim();
      const posLower = position.toLowerCase();

      // Check role filters
      const matchesRole = roleFilters.length === 0 || roleFilters.some((r) => posLower.includes(r.toLowerCase()));
      if (!matchesRole) continue;

      const fullName = `${item.first_name} ${item.last_name || ""}`.trim();
      results.push({
        contact_name: fullName,
        position: position || "Executive",
        email: email.toLowerCase(),
        confidence: item.confidence ?? 80,
        linkedin: item.linkedin || "",
        phone: item.phone_number || "",
      });
    }

    return results;
  } catch (err) {
    console.warn(`[Hunter Domain Search Error] ${err}`);
    return [];
  }
}

// ─── Main Comprehensive Email Verifier ──────────────────────────────────────

/**
 * Deep multi-stage verification for business owner & CEO prospect emails.
 * Enforces:
 * - Clean syntax without unicode/HTML artifacts
 * - No developer placeholders (username@website.com)
 * - No role-based/support/info/help desk emails
 * - No disposable temporary domains
 * - No aggregator platform domains (SignalHire, ZoomInfo, etc.)
 * - Real-time DNS MX record verification via DoH
 * - Optional local Docker verifier handshake
 */
export async function verifyBusinessEmail(
  rawEmail: string | undefined | null,
  options: {
    allowFreeEmails?: boolean;
    verifierUrl?: string;
    skipMxCheck?: boolean;
    hunterApiKey?: string;
  } = {}
): Promise<VerificationResult> {
  const cleanEmail = cleanAndSanitizeEmail(rawEmail);

  if (!cleanEmail) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: "",
      is_role_based: false,
      is_disposable: false,
      is_placeholder: true,
      has_mx: false,
      reason: "Empty or invalid email string",
    };
  }

  // 1. Strict RFC Syntax Regex
  const RFC_REGEX = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
  if (!RFC_REGEX.test(cleanEmail)) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: false,
      is_disposable: false,
      is_placeholder: false,
      has_mx: false,
      reason: "Failed RFC syntax check",
    };
  }

  const parts = cleanEmail.split("@");
  if (parts.length !== 2) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: false,
      is_disposable: false,
      is_placeholder: false,
      has_mx: false,
      reason: "Malformed email structure",
    };
  }

  const [localPart, domain] = parts;

  // 2. Placeholder local part & domain check
  if (PLACEHOLDER_USERNAMES.has(localPart) || PLACEHOLDER_DOMAINS.has(domain)) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: false,
      is_disposable: false,
      is_placeholder: true,
      has_mx: false,
      reason: `Placeholder or example email detected (${localPart}@${domain})`,
    };
  }

  // Check for common dummy patterns (e.g. test1, user123, john.doe)
  if (/^(test|user|demo|dummy|sample)\d*$/i.test(localPart)) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: false,
      is_disposable: false,
      is_placeholder: true,
      has_mx: false,
      reason: "Generic dummy username detected",
    };
  }

  // 3. Platform / Scraper domain check (e.g., contact@signalhire.com)
  if (SCRAPER_PLATFORM_DOMAINS.has(domain)) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: true,
      is_disposable: false,
      is_placeholder: false,
      has_mx: true,
      reason: `Directory/scraper platform domain detected (${domain})`,
    };
  }

  // 4. Role-based / Department / Compound inbox check
  if (isRoleOrDepartmentInbox(localPart, domain)) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: true,
      is_disposable: false,
      is_placeholder: false,
      has_mx: false,
      reason: `Role-based/department inbox rejected (${localPart}@${domain}). High conversion outreach requires direct owner/CEO emails.`,
    };
  }

  // 5. Disposable domain check
  if (DISPOSABLE_DOMAINS.has(domain)) {
    return {
      is_valid: false,
      email: rawEmail || "",
      clean_email: cleanEmail,
      is_role_based: false,
      is_disposable: true,
      is_placeholder: false,
      has_mx: false,
      reason: `Disposable temporary email provider rejected (${domain})`,
    };
  }

  // 6. Free email check for B2B executives (drops jane@gmail.com, dkj5052@gmail.com)
  if (FREE_EMAIL_PROVIDERS.has(domain)) {
    if (localPart.length <= 4) {
      return {
        is_valid: false,
        email: rawEmail || "",
        clean_email: cleanEmail,
        is_role_based: false,
        is_disposable: false,
        is_placeholder: true,
        has_mx: false,
        reason: `Suspicious short username on free mail provider (${localPart}@${domain})`,
      };
    }

    if (["jane", "john", "alex", "mike", "david", "sarah", "test", "user", "demo", "info"].includes(localPart)) {
      return {
        is_valid: false,
        email: rawEmail || "",
        clean_email: cleanEmail,
        is_role_based: false,
        is_disposable: false,
        is_placeholder: true,
        has_mx: false,
        reason: `Suspicious generic name on free mail provider (${localPart}@${domain})`,
      };
    }

    // Drops random alphanumeric patterns e.g. dkj5052, asdf1234, xyz9876
    if (/^[a-z]{1,4}\d{2,}/i.test(localPart) || /\d{3,}$/.test(localPart)) {
      return {
        is_valid: false,
        email: rawEmail || "",
        clean_email: cleanEmail,
        is_role_based: false,
        is_disposable: false,
        is_placeholder: true,
        has_mx: false,
        reason: `Suspicious random alphanumeric string on free mail provider (${localPart}@${domain})`,
      };
    }

    const digitCount = (localPart.match(/\d/g) || []).length;
    if (digitCount > 2) {
      return {
        is_valid: false,
        email: rawEmail || "",
        clean_email: cleanEmail,
        is_role_based: false,
        is_disposable: false,
        is_placeholder: true,
        has_mx: false,
        reason: `Free mail username contains excessive numeric digits (${localPart}@${domain})`,
      };
    }
  }

  // 6.5. Official Hunter.io API Verification (if HUNTER_API_KEY provided)
  if (options.hunterApiKey) {
    const hunterCheck = await verifyEmailWithHunter(cleanEmail, options.hunterApiKey);
    if (hunterCheck.checked) {
      if (!hunterCheck.is_valid) {
        return {
          is_valid: false,
          email: rawEmail || "",
          clean_email: cleanEmail,
          is_role_based: false,
          is_disposable: false,
          is_placeholder: false,
          has_mx: false,
          reason: hunterCheck.reason || "Rejected by Hunter.io verification (undeliverable or invalid)",
        };
      }
      return {
        is_valid: true,
        email: rawEmail || "",
        clean_email: cleanEmail,
        is_role_based: false,
        is_disposable: false,
        is_placeholder: false,
        has_mx: true,
      };
    }
  }

  // 7. Optional Self-Hosted Docker Microservice
  if (options.verifierUrl) {
    const ext = await queryExternalVerifier(cleanEmail, options.verifierUrl);
    if (ext.checked) {
      if (!ext.is_valid || ext.mailbox_exists === false) {
        return {
          is_valid: false,
          email: rawEmail || "",
          clean_email: cleanEmail,
          is_role_based: false,
          is_disposable: false,
          is_placeholder: false,
          has_mx: false,
          reason: "Rejected by local self-hosted SMTP verifier microservice (mailbox does not exist)",
        };
      }
    }
  }

  // 8. Real-Time DNS MX Verification (DoH)
  if (!options.skipMxCheck) {
    const hasMx = await verifyDomainMx(domain);
    if (!hasMx) {
      return {
        is_valid: false,
        email: rawEmail || "",
        clean_email: cleanEmail,
        is_role_based: false,
        is_disposable: false,
        is_placeholder: false,
        has_mx: false,
        reason: `Domain ${domain} has no valid DNS MX mail records (undeliverable)`,
      };
    }
  }

  return {
    is_valid: true,
    email: rawEmail || "",
    clean_email: cleanEmail,
    is_role_based: false,
    is_disposable: false,
    is_placeholder: false,
    has_mx: true,
  };
}

/**
 * Synchronous quick check for preliminary regex/role/placeholder filtering.
 * Used during parser text streaming before initiating network MX check.
 */
export function isQuickValidBusinessEmail(email: string | undefined | null): boolean {
  if (!email || typeof email !== "string") return false;
  const clean = cleanAndSanitizeEmail(email);
  if (!clean || !clean.includes("@")) return false;

  const [localPart, domain] = clean.split("@");
  if (!localPart || !domain) return false;

  if (PLACEHOLDER_USERNAMES.has(localPart) || PLACEHOLDER_DOMAINS.has(domain)) return false;
  if (isRoleOrDepartmentInbox(localPart, domain)) return false;
  if (SCRAPER_PLATFORM_DOMAINS.has(domain)) return false;
  if (DISPOSABLE_DOMAINS.has(domain)) return false;

  // Reject generic or random strings on free email providers
  if (FREE_EMAIL_PROVIDERS.has(domain)) {
    if (localPart.length <= 4 || ["jane", "john", "alex"].includes(localPart)) return false;
    if (/^[a-z]{1,4}\d{2,}/i.test(localPart) || /\d{3,}$/.test(localPart)) return false;
    const digitCount = (localPart.match(/\d/g) || []).length;
    if (digitCount > 2) return false;
  }

  return true;
}
