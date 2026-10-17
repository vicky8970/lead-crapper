// ─── HTML Parser & Data Extractor ────────────────────────────────────────────
// Ported from Python parse_html_deep() using Cheerio (replaces BeautifulSoup)

import * as cheerio from "cheerio";
import type { ParsedLeadData, SocialLinks } from "./types";
import { extractDomain, extractRootUrl, isJunkCompanyName, cleanCompanyName, validateGenuineEmail, validateGenuinePhone } from "./utils";
import { cleanAndSanitizeEmail } from "./verifier";

// ─── Regex Patterns ─────────────────────────────────────────────────────────

const US_STATE_ABBRS =
  "(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)";

const ADDRESS_REGEX = new RegExp(
  `\\b\\d{1,5}\\s+[\\w\\s.,#-]+,\\s*(?:Suite|Ste|Floor|Fl|Building|Bldg|#)?\\s*[\\w\\d-]*,\\s*[\\w\\s]+(?:,\\s*${US_STATE_ABBRS})?\\s+\\d{5}(?:-\\d{4})?\\b`,
  "i"
);

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_REGEX = /(?:\+?1[-.\s]?)?\(?[2-9]\d{2}\)?[-.\s]?[2-9]\d{2}[-.\s]?\d{4}\b|\+?\d{1,3}[-.\s]\d{3,4}[-.\s]\d{4,6}\b/g;

const JUNK_EMAIL_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"];
const JUNK_EMAIL_KEYWORDS = ["wixpress", "example", "domain", "sentry", "wordpress"];

// ─── Main Parser ────────────────────────────────────────────────────────────

/**
 * Deep HTML parsing and extraction — extracts company name, contact name,
 * email, phone, address, and social media links from raw HTML.
 * Direct port of Python parse_html_deep() using Cheerio.
 */
export function parseHtmlDeep(html: string, url: string): ParsedLeadData {
  const $ = cheerio.load(html);
  const domainRoot = extractRootUrl(url);

  let companyName = "";
  let contactName = "";
  let email = "";
  let phone = "";
  let address = "";
  const socials: SocialLinks = { linkedin: "", twitter: "", instagram: "", facebook: "" };

  let jsonLdName = "";

  // ─── 1. JSON-LD Structured Data Parsing ───────────────────────────────
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const text = $(el).html();
      if (!text) return;
      const data = JSON.parse(text);
      const items = Array.isArray(data) ? data : [data];

      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;

        // Address extraction
        const addrData = item.address;
        if (typeof addrData === "object" && addrData !== null) {
          const parts = [
            addrData.streetAddress,
            addrData.addressLocality,
            addrData.addressRegion,
            addrData.postalCode,
          ].filter(Boolean);
          if (parts.length > 0) address = parts.join(", ");
        } else if (typeof addrData === "string" && addrData.length > 5) {
          address = addrData;
        }

        // Company name from JSON-LD
        if (!jsonLdName) {
          const nameVal = item.name || item.legalName;
          if (nameVal && typeof nameVal === "string") {
            jsonLdName = nameVal.trim();
          }
        }

        // Phone from JSON-LD
        if (!phone && item.telephone) {
          phone = String(item.telephone).trim();
        }

        // Email from JSON-LD
        if (!email && item.email) {
          const clean = cleanAndSanitizeEmail(String(item.email));
          if (validateGenuineEmail(clean)) {
            email = clean;
          }
        }

        // Contact person from JSON-LD (prioritize founder / owner / executive)
        if (!contactName) {
          const founder = item.founder || item.employee || item.contactPoint || item.author;
          if (typeof founder === "object" && founder?.name) {
            const role = item.founder ? " (Founder)" : "";
            contactName = `${String(founder.name).trim()}${role}`;
          }
        }
      }
    } catch {
      // Invalid JSON-LD, skip
    }
  });

  // ─── 2. Company Name ──────────────────────────────────────────────────
  const rawTitle = $("title").first().text().trim();
  const ogSiteName = $('meta[property="og:site_name"]').attr("content");
  if (ogSiteName && !isJunkCompanyName(ogSiteName)) {
    companyName = ogSiteName.trim();
  } else {
    companyName = cleanCompanyName(rawTitle, url, jsonLdName);
  }

  // Clone body and remove code, pre, script, style, comments to prevent scraping developer placeholders
  const cleanBody = $("body").clone();
  cleanBody.find("script, style, code, pre, noscript, svg, path, iframe").remove();
  const bodyText = cleanBody.text().replace(/\s+/g, " ");

  // ─── 3. Emails ────────────────────────────────────────────────────────
  if (!email) {
    // Check mailto links first
    $("a[href^='mailto:']").each((_, el) => {
      if (email) return;
      const rawHref = ($(el).attr("href") || "").split("?")[0].trim();
      const cleanHref = cleanAndSanitizeEmail(rawHref);
      if (cleanHref && validateGenuineEmail(cleanHref)) {
        email = cleanHref;
      }
    });
  }
  if (!email) {
    // Extract from stripped page text (no code or script snippets)
    const rawMatches = bodyText.match(EMAIL_REGEX) || [];
    for (const raw of rawMatches) {
      const clean = cleanAndSanitizeEmail(raw);
      if (clean && validateGenuineEmail(clean)) {
        email = clean;
        break;
      }
    }
  }

  // ─── 4. Phones ────────────────────────────────────────────────────────
  if (!phone) {
    $("a[href^='tel:']").each((_, el) => {
      if (phone) return;
      const hrefTel = ($(el).attr("href") || "").replace(/^tel:/i, "").trim();
      if (hrefTel && validateGenuinePhone(hrefTel)) phone = hrefTel;
    });
  }
  if (!phone) {
    const rawPhones = bodyText.match(PHONE_REGEX) || [];
    for (const p of rawPhones) {
      if (validateGenuinePhone(p)) {
        phone = p.trim();
        break;
      }
    }
  }

  // ─── 5. Decision Maker / Executive Extraction ─────────────────────────
  if (!contactName) {
    // Detect human executive titles: "John Smith, Founder & CEO" or "CEO: Sarah Connor"
    const execMatch = bodyText.match(
      /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\s*[-–—|:,]?\s*(?:(?:is\s+(?:the\s+)?)?(?:Founder|Co-Founder|CEO|Chief Executive Officer|Owner|Managing Director|President|Principal))\b/
    );
    if (execMatch && execMatch[1] && execMatch[1].length < 35 && !isJunkCompanyName(execMatch[1])) {
      contactName = `${execMatch[1].trim()} (Owner/CEO)`;
    } else {
      const revExecMatch = bodyText.match(
        /\b(?:(?:Founder|Co-Founder|CEO|Chief Executive Officer|Owner|Managing Director|President)\s*[-–—|:,]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}))\b/
      );
      if (revExecMatch && revExecMatch[1] && revExecMatch[1].length < 35 && !isJunkCompanyName(revExecMatch[1])) {
        contactName = `${revExecMatch[1].trim()} (Owner/CEO)`;
      }
    }
  }

  // ─── 5. Address ───────────────────────────────────────────────────────
  if (!address) {
    const addrTag = $("address").first();
    if (addrTag.length) {
      const addrText = addrTag.text().replace(/\s+/g, " ").trim();
      if (addrText.length > 10) address = addrText;
    }
  }
  if (!address) {
    const pageText = $.text();
    const matches = pageText.match(ADDRESS_REGEX);
    if (matches) address = matches[0].replace(/\s+/g, " ").trim();
  }

  // ─── 6. Contact Person ────────────────────────────────────────────────
  if (!contactName) {
    const authorMeta = $('meta[name="author"]').attr("content");
    if (authorMeta) contactName = authorMeta.trim();
  }
  if (!contactName) {
    const patterns = [
      /(?:founder|ceo|cto|director|managing\s+director|owner|contact\s+person)\s*[:\-–]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})/i,
      /([A-Z][a-z]+\s+[A-Z][a-z]+),\s*(?:Founder|CEO|CTO|Managing Director|Owner)/i,
    ];
    const pageText = $.text();
    for (const pat of patterns) {
      const match = pat.exec(pageText);
      if (match) {
        const candidate = match[1].trim();
        const blocked = ["about", "contact", "home", "services", "privacy", "terms"];
        if (candidate.length > 3 && !blocked.some((kw) => candidate.toLowerCase().includes(kw))) {
          contactName = candidate;
          break;
        }
      }
    }
  }

  // ─── 7. Social Links ─────────────────────────────────────────────────
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") || "";
    if (href.includes("linkedin.com") && !socials.linkedin && !href.includes("share")) {
      socials.linkedin = href;
    } else if (
      (href.includes("twitter.com") || href.includes("x.com")) &&
      !socials.twitter &&
      !href.includes("intent")
    ) {
      socials.twitter = href;
    } else if (href.includes("instagram.com") && !socials.instagram) {
      socials.instagram = href;
    } else if (href.includes("facebook.com") && !socials.facebook && !href.includes("sharer")) {
      socials.facebook = href;
    }
  });

  return {
    company_name: companyName,
    contact_name: contactName,
    email,
    phone,
    website: domainRoot,
    address,
    social_media_links: socials,
  };
}

/**
 * Find contact, about, team, and agent subpage URLs from parsed HTML.
 */
export function findContactPageUrls(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const candidates = new Set<string>();

  const keywords = [
    "leadership", "management", "executives", "founders", "our-team", "team",
    "board", "about", "contact", "agents", "offices", "reach-us", "get-in-touch"
  ];

  $("a[href]").each((_, el) => {
    if (candidates.size >= 5) return false;
    const text = $(el).text().toLowerCase();
    const href = ($(el).attr("href") || "").toLowerCase();

    if (keywords.some((kw) => text.includes(kw) || href.includes(kw)) && !href.startsWith("mailto:") && !href.startsWith("tel:")) {
      try {
        const resolved = new URL($(el).attr("href") || "", baseUrl).href;
        if (resolved !== baseUrl && !resolved.endsWith("#") && !resolved.includes("javascript:")) {
          candidates.add(resolved);
        }
      } catch {
        // Invalid URL, skip
      }
    }
  });

  return Array.from(candidates);
}
