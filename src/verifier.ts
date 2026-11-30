// ─── Open-Source Email & Decision Maker Verification Engine ───────────────────
// Self-hostable, 100% free multi-layer pipeline:
// Layer 1: Unicode & HTML artifact sanitization (fixes \u003e, &gt;, etc.)
// Layer 2: Strict RFC syntax validation
// Layer 3: Placeholder / dummy / example email detection
// Layer 4: Role-based / department inbox detection (purges support@, info@, etc.)
// Layer 5: Disposable / temporary email blacklist
// Layer 6: Real-time DNS MX record verification (via Cloudflare DoH & Google DoH)
// Layer 7: Self-hosted Docker verifier bridge (umuterturk/email-verifier, reacherhq)

import net from "node:net";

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

// Generic role-based / department inboxes (MUST NEVER be accepted as Owner/CEO leads)
const ROLE_AND_DEPARTMENT_LOCAL_PARTS = new Set([
  // Shared company inboxes (generic department emails, not direct personal executive inboxes)
  "sales", "sale", "hello", "hi", "info", "information", "contact", "contacts",
  "contactus", "contact-us", "support", "supporter", "help", "helpdesk",
  "admin", "administrator", "administration", "office", "frontoffice", "backoffice",
  "service", "services", "customercare", "customerservice", "care", "customer", "customers",
  "enquiry", "enquiries", "inquiry", "inquiries", "team", "general", "generalinfo",
  "marketing", "market", "feedback", "reception", "frontdesk", "desk",
  "operations", "ops", "orders", "order", "mail", "mailbox", "inbox",
  "editorial", "editor", "pr", "press", "media", "advertising", "ads",
  "biz", "business", "client", "clients", "connect", "booking", "bookings",
  "reservation", "reservations", "query", "queries", "member", "members", "membership",
  "billing", "invoicing", "invoice", "accounts", "accounting", "finance", "payables", "receivables",
  "hr", "humanresources", "careers", "career", "jobs", "job", "recruiting", "recruitment",
  "intern", "internship", "legal", "compliance", "privacy", "terms", "security", "abuse",
  "noreply", "no-reply", "donotreply", "do-not-reply", "mailer-daemon", "postmaster",
  "webmaster", "hostmaster", "noc", "bounce", "daemon", "spam", "system", "notification",
  "notifications", "alert", "alerts", "automated", "auto-reply", "autoreply", "bot",
  "investor", "investors", "ir", "kitchen", "tpwkitchen", "rfam-help", "jubao", "kefu"
]);

/**
 * Check if a local-part or domain corresponds to a generic role-based / department / bot inbox.
 * Strict decision-maker outreach requires direct personal executive emails (e.g. john@company.com),
 * NEVER generic department inboxes like sales@fotmob.com, hello@domain.com, or info@domain.com.
 */
export function isRoleOrDepartmentInbox(localPart: string, domain: string): boolean {
  const lp = localPart.toLowerCase().trim();
  const dom = domain.toLowerCase().trim();

  // 1. Exact match in role-based / department / system keywords
  if (ROLE_AND_DEPARTMENT_LOCAL_PARTS.has(lp)) return true;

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

  // 3. Reject generic role prefixes or compound role local-parts (e.g. sales-team, info.dept, guardian.letters, editor@)
  if (/(?:^|[._-])(sales|hello|info|contact|support|help|admin|office|service|enquir|inquir|team|market|press|billing|account|job|career|hr|legal|noreply|bounce|postmaster|letters?|news|tips|opinion|comment|editor|editorial)(?:[._-]|\d|$)/i.test(lp)) {
    // Exception: Allow direct executive titles: ceo, founder, owner, president, director
    if (!/^(ceo|founder|owner|president|director)$/i.test(lp)) {
      return true;
    }
  }

  // 4. Reject generic role names on free email providers
  if (FREE_EMAIL_PROVIDERS.has(dom)) {
    if (["info", "support", "contact", "sales", "service", "office", "admin", "help", "billing", "desk", "hello", "letters", "news"].includes(lp)) {
      return true;
    }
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

// ─── Real-Time SMTP Mailbox Handshake Verification ───────────────────────────

// In-memory cache for mailbox SMTP verification results
const SMTP_MAILBOX_CACHE = new Map<string, { exists: boolean; reason: string; checkedAt: number }>();
const SMTP_CACHE_TTL_MS = 1000 * 60 * 30; // 30 minutes

/**
 * Real-time SMTP mailbox handshake verification.
 * Connects directly to destination MX server on port 25 and checks if mailbox exists
 * via RCPT TO command without sending any message.
 * Catches fake/hallucinated emails like guy@fidely.com before they bounce in Resend.
 */
export async function checkMailboxViaSmtp(
  email: string,
  fromDomain = "zuxxis.in"
): Promise<{ exists: boolean; reason: string }> {
  if (!email || !email.includes("@")) {
    return { exists: false, reason: "Invalid email format" };
  }

  const clean = email.toLowerCase().trim();
  const cached = SMTP_MAILBOX_CACHE.get(clean);
  if (cached && Date.now() - cached.checkedAt < SMTP_CACHE_TTL_MS) {
    return { exists: cached.exists, reason: cached.reason };
  }

  const [localPart, domain] = clean.split("@");

  // Resolve primary MX exchange host via Cloudflare DoH
  let mxHost: string | null = null;
  try {
    const cfUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`;
    const resp = await fetch(cfUrl, {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(3500),
    });

    if (resp.ok) {
      const data = (await resp.json()) as any;
      if (Array.isArray(data.Answer) && data.Answer.length > 0) {
        const mxList = data.Answer
          .filter((a: any) => a.type === 15)
          .map((a: any) => {
            const parts = (a.data || "").trim().split(/\s+/);
            return {
              priority: parseInt(parts[0] || "10", 10),
              exchange: (parts[1] || "").replace(/\.$/, ""),
            };
          })
          .sort((a: any, b: any) => a.priority - b.priority);

        if (mxList.length > 0 && mxList[0].exchange) {
          mxHost = mxList[0].exchange;
        }
      }
    }
  } catch {}

  // Fallback to Google DoH if Cloudflare fails
  if (!mxHost) {
    try {
      const gUrl = `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`;
      const resp = await fetch(gUrl, { signal: AbortSignal.timeout(3500) });
      if (resp.ok) {
        const data = (await resp.json()) as any;
        if (Array.isArray(data.Answer) && data.Answer.length > 0) {
          const mxList = data.Answer
            .filter((a: any) => a.type === 15)
            .map((a: any) => {
              const parts = (a.data || "").trim().split(/\s+/);
              return {
                priority: parseInt(parts[0] || "10", 10),
                exchange: (parts[1] || "").replace(/\.$/, ""),
              };
            })
            .sort((a: any, b: any) => a.priority - b.priority);

          if (mxList.length > 0 && mxList[0].exchange) {
            mxHost = mxList[0].exchange;
          }
        }
      }
    } catch {}
  }

  if (!mxHost) {
    const res = { exists: false, reason: `No MX records found for domain ${domain}` };
    SMTP_MAILBOX_CACHE.set(clean, { ...res, checkedAt: Date.now() });
    return res;
  }

  // Cloudflare Workers and serverless edge runtimes strictly prohibit outbound port 25.
  // In this edge environment, domain MX record verification via DoH is the authoritative validation.
  const isEdgeRuntime =
    (typeof navigator !== "undefined" && navigator.userAgent?.includes("Cloudflare-Workers")) ||
    typeof (globalThis as any).WebSocketPair !== "undefined" ||
    !(globalThis as any).process?.versions?.node;

  if (isEdgeRuntime) {
    const res = {
      exists: true,
      reason: `Edge runtime (port 25 blocked by platform policy); MX verified for ${domain} (${mxHost})`,
    };
    SMTP_MAILBOX_CACHE.set(clean, { ...res, checkedAt: Date.now() });
    return res;
  }

  // Perform SMTP RCPT TO handshake (for Node.js / VPS / Docker environments)
  return new Promise((resolve) => {
    let resolved = false;
    let socket: any = null;

    const finish = (result: { exists: boolean; reason: string }) => {
      if (!resolved) {
        resolved = true;
        if (socket) {
          try {
            socket.destroy();
          } catch {}
        }
        SMTP_MAILBOX_CACHE.set(clean, { ...result, checkedAt: Date.now() });
        resolve(result);
      }
    };

    try {
      socket = net.createConnection(25, mxHost);
      socket.setTimeout(6000, () => {
        finish({ exists: false, reason: "SMTP server response timed out" });
      });

      socket.on("error", (err: any) => {
        const errMsg = String(err?.message || err);
        // On Cloudflare Workers or serverless edge, direct outbound port 25 is prohibited by the platform.
        // In that environment, the domain MX records were already verified via DoH in step 8.
        if (
          errMsg.includes("prohibited") ||
          errMsg.includes("EACCES") ||
          errMsg.includes("not permitted") ||
          errMsg.includes("unsupported")
        ) {
          finish({
            exists: true,
            reason: `Edge runtime prohibited port 25; domain verified via primary MX (${mxHost})`,
          });
          return;
        }
        finish({ exists: false, reason: `SMTP connection error: ${errMsg}` });
      });

      let step = 0;
      let buffer = "";

      socket.on("data", (chunk: any) => {
        buffer += chunk.toString();

        if (step === 0 && buffer.includes("220")) {
          buffer = "";
          step = 1;
          socket.write(`HELO ${fromDomain}\r\n`);
        } else if (step === 1 && buffer.includes("250")) {
          buffer = "";
          step = 2;
          socket.write(`MAIL FROM:<verify@${fromDomain}>\r\n`);
        } else if (step === 2 && buffer.includes("250")) {
          buffer = "";
          step = 3;
          socket.write(`RCPT TO:<${clean}>\r\n`);
        } else if (step === 3) {
          const reply = buffer.trim();
          try {
            socket.write("QUIT\r\n");
          } catch {}

          if (reply.startsWith("250")) {
            finish({ exists: true, reason: "Mailbox verified active (250 OK)" });
          } else if (/^55\d/.test(reply)) {
            finish({
              exists: false,
              reason: `Mailbox rejected by server: ${reply.split("\r\n")[0]}`,
            });
          } else {
            finish({
              exists: false,
              reason: `Unconfirmed mailbox response: ${reply.split("\r\n")[0]}`,
            });
          }
        }
      });
    } catch (e: any) {
      const errMsg = String(e?.message || e);
      if (
        errMsg.includes("prohibited") ||
        errMsg.includes("EACCES") ||
        errMsg.includes("not permitted") ||
        errMsg.includes("unsupported")
      ) {
        finish({
          exists: true,
          reason: `Edge runtime prohibited port 25; domain verified via primary MX (${mxHost})`,
        });
        return;
      }
      finish({ exists: false, reason: `SMTP socket initialization error: ${errMsg}` });
    }
  });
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

let _hunterQuotaExhausted = false;

/**
 * Verify email deliverability using official Hunter.io Email Verifier API.
 */
export async function verifyEmailWithHunter(
  email: string,
  apiKey: string
): Promise<{ checked: boolean; is_valid: boolean; score?: number; reason?: string }> {
  if (!apiKey || !email || _hunterQuotaExhausted) return { checked: false, is_valid: false };

  try {
    const url = `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${apiKey}`;
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(5000),
    });

    if (resp.status === 429) {
      _hunterQuotaExhausted = true;
      console.warn("[Hunter Notice] Hunter.io quota reached. Gracefully falling back to DNS MX verification.");
      return { checked: false, is_valid: false };
    }

    if (resp.ok) {
      const json = (await resp.json()) as any;
      const data = json?.data;
      if (data) {
        const status = data.status; // "valid", "invalid", "accept_all", "webmail", "disposable"
        const score = data.score ?? 0;
        const isDeliverable = status === "valid" || (status === "webmail" && score >= 70) || (status === "accept_all" && score >= 75);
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

let _abstractQuotaExhausted = false;

/**
 * Verify email deliverability and live mailbox existence via AbstractAPI.
 * Performs deep SMTP handshake over HTTP to catch non-existent mailboxes without port 25 block.
 */
export async function verifyEmailDeliverabilityWithAbstractApi(
  email: string,
  apiKey: string
): Promise<{ checked: boolean; is_valid: boolean; reason?: string }> {
  if (!apiKey || !email || !email.includes("@") || _abstractQuotaExhausted) {
    return { checked: false, is_valid: false };
  }

  try {
    const url = `https://emailreputation.abstractapi.com/v1?api_key=${encodeURIComponent(
      apiKey
    )}&email=${encodeURIComponent(email)}`;

    const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });

    if (resp.status === 429 || resp.status === 401 || resp.status === 402) {
      _abstractQuotaExhausted = true;
      console.warn("[AbstractAPI Notice] AbstractAPI quota reached. Gracefully falling back to DNS MX verification.");
      return { checked: false, is_valid: false };
    }

    if (resp.ok) {
      const data = (await resp.json()) as any;
      if (data?.error?.code === "quota_reached") {
        _abstractQuotaExhausted = true;
        return { checked: false, is_valid: false };
      }
      const deliverability = data.email_deliverability;
      if (deliverability) {
        const isSmtpValid = deliverability.is_smtp_valid !== false;
        const status = (deliverability.status || "").toLowerCase();
        const isUndeliverable = status === "undeliverable" || deliverability.is_smtp_valid === false;
        const isDisposable = data.email_quality?.is_disposable === true;

        if (isUndeliverable) {
          return {
            checked: true,
            is_valid: false,
            reason: "Mailbox does not exist (SMTP check failed via AbstractAPI)",
          };
        }

        if (isDisposable) {
          return {
            checked: true,
            is_valid: false,
            reason: "Disposable temporary email domain (AbstractAPI)",
          };
        }

        const isDeliverable = status === "deliverable" && isSmtpValid;
        return {
          checked: true,
          is_valid: isDeliverable,
          reason: isDeliverable ? undefined : `AbstractAPI status: ${status}`,
        };
      }
    }
  } catch (err) {
    console.warn(`[AbstractAPI Error] ${err}`);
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
  roleFilters: string[] = [
    "owner", "president", "ceo", "founder", "co-founder", "director", "partner",
    "principal", "managing director", "chief", "cfo", "coo", "cto", "vp",
    "vice president", "officer", "executive", "head", "general manager"
  ]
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
    abstractApiKey?: string;
    skipSmtpCheck?: boolean;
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

  // 4b. Soft warning: check if email is a strict personal .com executive email
  if (!isStrictPersonalEmail(cleanEmail)) {
    console.warn(`[Email Quality Warning] Email "${cleanEmail}" is not a strict personal .com executive email — may be department/non-.com (soft signal, not blocking).`);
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

  // 8. Live Mailbox SMTP Verification: Hunter.io Primary with AbstractAPI Fallback
  let mailboxChecked = false;

  if (options.hunterApiKey) {
    const hunter = await verifyEmailWithHunter(cleanEmail, options.hunterApiKey);
    if (hunter.checked) {
      if (hunter.is_valid) {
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
      
      // If Hunter rejected due to accept_all/uncertainty but AbstractAPI is available, let AbstractAPI confirm SMTP
      if (hunter.reason?.includes("accept_all") && options.abstractApiKey) {
        // Fall through to AbstractAPI
      } else if (!options.abstractApiKey) {
        mailboxChecked = true;
        return {
          is_valid: false,
          email: rawEmail || "",
          clean_email: cleanEmail,
          is_role_based: false,
          is_disposable: false,
          is_placeholder: false,
          has_mx: true,
          reason: hunter.reason || "Mailbox rejected by Hunter deliverability check",
        };
      }
    }
  }

  // Fallback to AbstractAPI if Hunter was unavailable, rate-limited (429), or returned uncertain deliverability
  if (!mailboxChecked && options.abstractApiKey) {
    const abs = await verifyEmailDeliverabilityWithAbstractApi(cleanEmail, options.abstractApiKey);
    if (abs.checked) {
      mailboxChecked = true;
      if (!abs.is_valid) {
        return {
          is_valid: false,
          email: rawEmail || "",
          clean_email: cleanEmail,
          is_role_based: false,
          is_disposable: false,
          is_placeholder: false,
          has_mx: true,
          reason: abs.reason || "Mailbox does not exist (SMTP check failed via AbstractAPI)",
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

  // 9. Real-Time DNS MX Verification (DoH - fallback when no API keys are provided)
  if (!mailboxChecked && !options.skipMxCheck) {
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

  // 10. Local / VPS SMTP Mailbox Handshake Verification (Only in Node / VPS environments, NEVER on Edge/Cloudflare Workers)
  const isCloudflareEdge =
    typeof (globalThis as any).WebSocketPair !== "undefined" ||
    Boolean((globalThis as any).process?.env?.CF_PAGES) ||
    Boolean(options.skipSmtpCheck);

  if (!mailboxChecked && !options.skipSmtpCheck && !isCloudflareEdge) {
    try {
      const smtpCheck = await checkMailboxViaSmtp(cleanEmail);
      if (!smtpCheck.exists) {
        return {
          is_valid: false,
          email: rawEmail || "",
          clean_email: cleanEmail,
          is_role_based: false,
          is_disposable: false,
          is_placeholder: false,
          has_mx: true,
          reason: smtpCheck.reason || "Mailbox rejected by destination mail server (SMTP handshake)",
        };
      }
    } catch {}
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

// ─── Strict Personal Executive Email Filter ──────────────────────────────────

// Generic local parts that indicate non-personal / department emails
const GENERIC_LOCAL_PARTS_PERSONAL = new Set([
  "noreply", "info", "support", "hello", "contact", "admin", "office",
  "help", "sales", "team", "feedback", "enquiry", "query", "hi",
  "notification", "newsletter", "billing", "accounts", "hr", "career",
  "jobs", "recruitment", "legal", "privacy",
]);

/**
 * Returns true ONLY if the email is a strict personal executive email:
 * - Domain ends in .com (primary preference)
 * - Local part is NOT role-based or generic
 * - Local part looks like a real person name (letters with optional dot/underscore)
 * - Local part is NOT purely numeric, doesn't start with numbers, not > 25 chars
 */
export function isStrictPersonalEmail(email: string): boolean {
  if (!email || typeof email !== "string") return false;
  const lower = email.toLowerCase().trim();
  if (!lower.includes("@")) return false;

  const atIdx = lower.lastIndexOf("@");
  const localPart = lower.substring(0, atIdx);
  const domain = lower.substring(atIdx + 1);

  // 1. Must end in .com (primary commercial preference), or legitimate commercial TLDs (.co.in, .in for Indian businesses, .co, .io, .net)
  const isCom = domain.endsWith(".com");
  const isIndianTld = domain.endsWith(".in") || domain.endsWith(".co.in");
  const isOtherBusinessTld = domain.endsWith(".co") || domain.endsWith(".io") || domain.endsWith(".net");
  if (!isCom && !isIndianTld && !isOtherBusinessTld) return false;

  // 2. Local part must not be in role/department set
  if (ROLE_AND_DEPARTMENT_LOCAL_PARTS.has(localPart)) return false;
  if (GENERIC_LOCAL_PARTS_PERSONAL.has(localPart)) return false;

  // 3. Must not be purely numeric
  if (/^\d+$/.test(localPart)) return false;

  // 4. Must not start with a number
  if (/^\d/.test(localPart)) return false;

  // 5. Must not exceed 25 characters
  if (localPart.length > 25) return false;

  // 6. Must contain at least one letter
  if (!/[a-z]/.test(localPart)) return false;

  // 7. Local part pattern: letters, optionally separated by dot/underscore (name-like)
  //    Allows: john, jsmith, john.smith, john_doe, johnsmith, vicky, etc.
  //    Rejects: purely random strings like "xd82f", "asdf1234"
  if (!/^[a-z]+([._-][a-z0-9]+)*[a-z0-9]*$/.test(localPart)) return false;

  // 8. Reject generic role patterns even inside compound local parts
  const rolePattern = /(?:^|[._-])(sales|hello|info|contact|support|help|admin|office|service|enquir|inquir|team|market|press|billing|account|job|career|hr|legal|noreply|newsletter|notification|feedback|privacy)(?:[._-]|$)/i;
  if (rolePattern.test(localPart)) return false;

  return true;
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
