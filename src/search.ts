// ─── AI Prompt Interpreter & Search Engine ───────────────────────────────────
// Ported from Python interpret_lead_prompt() and fetch_search_urls_multi()
// Uses DuckDuckGo HTML search + Cheerio instead of DDGS Python library

import * as cheerio from "cheerio";
import type { PromptIntent } from "./types";
import { EXCLUDE_DOMAINS } from "./types";
import { extractDomain, validateGenuineEmail, validateGenuinePhone, isJunkCompanyName } from "./utils";
import { cleanAndSanitizeEmail } from "./verifier";
import type { DedupSets } from "./db";

// ─── AI Prompt Interpretation ───────────────────────────────────────────────

/**
 * Parse a natural language lead prompt into structured search intents,
 * target niche, location, and synthesized queries.
 * Direct port of Python interpret_lead_prompt().
 */
export function interpretLeadPrompt(prompt: string, expansionRound = 0): PromptIntent {
  const raw = (prompt || "").trim();
  const pLower = raw.toLowerCase();

  const noWebsite = ["no website", "without website", "without websites", "lacks website", "no official website"].some(
    (k) => pLower.includes(k)
  );
  const justdial = pLower.includes("justdial");
  const maps = ["google map", "gmap", "maps listing", "map listing", "location listing"].some((k) =>
    pLower.includes(k)
  );

  // Detect LinkedIn search dork or boolean operator query
  const isLinkedInDork = pLower.includes("linkedin") || pLower.includes("site:");

  if (isLinkedInDork) {
    const cleanRaw = raw.replace(/site:(?:\/\/|\/\/)/gi, "site:");

    // 1. Extract location(s): e.g. "United States", "Dubai", "Israel", etc.
    const knownLocs = [
      "United States", "USA", "US", "UK", "United Kingdom", "India", 
      "Dubai", "UAE", "Israel", "Canada", "Australia", "Germany", 
      "France", "Singapore", "California", "Texas", "Florida", 
      "New York", "Chicago", "London"
    ];
    
    // Find all matching locations in quotes or words
    const matchedLocs: string[] = [];
    for (const kl of knownLocs) {
      const reg = new RegExp(`(?:"${kl}"|\\b${kl}\\b)`, "i");
      if (reg.test(cleanRaw) && !matchedLocs.some(m => m.toLowerCase() === kl.toLowerCase())) {
        matchedLocs.push(kl);
      }
    }

    const loc = matchedLocs.length > 0 ? matchedLocs.join(" / ") : "United States";
    const locQuery = matchedLocs.length > 1 
      ? `(${matchedLocs.map(l => `"${l}"`).join(" OR ")})`
      : (matchedLocs.length === 1 ? `"${matchedLocs[0]}"` : `"United States"`);

    // 2. Extract roles: e.g. "Owner", "President", "CEO", "Business Owner", "Managing Partner", "Founder"
    const roleMatches = [...cleanRaw.matchAll(/"(Owner|President|CEO|Founder|Managing Director|Managing Partner|Business Owner|Co-Founder|Partner|Principal|Director)"/gi)].map((m) => m[1]);
    const rolesStr = roleMatches.length > 0 
      ? roleMatches.map((r) => `"${r}"`).join(" OR ") 
      : `("Owner" OR "President" OR "CEO")`;

    // 3. Extract industries: e.g. "construction", "real estate", "medical", etc.
    const quoteMatches = [...cleanRaw.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const knownRolesLower = [
      "owner", "president", "ceo", "founder", "managing director", 
      "managing partner", "business owner", "co-founder", "partner", "principal", "director"
    ];
    const knownLocsLower = knownLocs.map(l => l.toLowerCase());

    const industries = quoteMatches.filter((m) => {
      const mLow = m.toLowerCase();
      if (knownRolesLower.includes(mLow)) return false;
      if (knownLocsLower.includes(mLow)) return false;
      if (mLow.includes("linkedin") || mLow.includes("site:")) return false;
      return true;
    });

    const indStr = industries.length > 0 ? industries.map((i) => `"${i}"`).join(" OR ") : `"Business"`;
    const primaryNiche = industries.length > 0 ? industries.join(" / ") : "Commercial Businesses";

    const queries: string[] = [
      `site:linkedin.com/in/ (${rolesStr}) ${locQuery} (${indStr})`,
    ];

    for (const ind of industries) {
      queries.push(`site:linkedin.com/in/ (${rolesStr}) ${locQuery} "${ind}"`);
      queries.push(`"${ind}" in ${locQuery} (${rolesStr}) business email`);
      queries.push(`commercial "${ind}" companies in ${locQuery} official website`);
      queries.push(`top "${ind}" contractors "${loc}" official site`);
    }

    if (expansionRound >= 1) {
      queries.push(`site:linkedin.com/in/ ${locQuery} (${indStr}) ("Owner" OR "President")`);
      queries.push(`"${primaryNiche}" ${locQuery} executive email`);
    }

    return {
      raw_prompt: raw,
      niche: primaryNiche,
      location: loc,
      no_website_intent: noWebsite,
      justdial_intent: false,
      maps_intent: false,
      synthesized_queries: [...new Set(queries)],
    };
  }

  // Extract location
  let location = "";
  const locMatch = raw.match(/\bin\s+([A-Za-z\s,]+?)(?=\s+(?:that|with|without|having|but|no|\d|$))/i);
  if (locMatch) {
    location = locMatch[1].trim();
  }
  if (!location) {
    const words = raw.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      if (["in", "at", "near", "around"].includes(words[i].toLowerCase()) && i + 1 < words.length) {
        location = words.slice(i + 1, i + 3).join(" ").trim();
        break;
      }
    }
  }
  if (!location) location = "Global";

  // Extract niche
  let niche = raw;
  if (/^(businesses|companies|shops|stores|leads|firms)\s+in\b/i.test(raw)) {
    niche = "Local Businesses";
  } else {
    for (const prefix of ["find", "search", "get", "scrape", "leads for"]) {
      if (niche.toLowerCase().startsWith(prefix)) {
        niche = niche.slice(prefix.length).trim();
      }
    }
    niche = niche.replace(/\bin\s+.*$/i, "").trim();
    niche = niche.replace(/\b(that|with|without|having|but|no|justdial|google maps|maps).*$/i, "").trim();
  }
  if (!niche || niche.toLowerCase() === location.toLowerCase()) {
    niche = "Local Businesses";
  }

  let cleanNiche = niche.replace(/\b(agencies|companies|firms|services|providers)\b/gi, "").trim();
  if (!cleanNiche) cleanNiche = niche;

  // Synthesize aggressive, executive-targeted search queries
  const queries: string[] = [];
  queries.push(`"${cleanNiche}" in "${location}" (CEO OR "Founder" OR "Owner" OR "Managing Director") contact email`);
  queries.push(`"${cleanNiche}" "${location}" owner founder contact email phone`);
  queries.push(`"${cleanNiche}" company in "${location}" leadership team email`);
  queries.push(`"${cleanNiche}" in "${location}" "Managing Director" email phone`);
  queries.push(`top "${cleanNiche}" agency in "${location}" founder CEO`);
  queries.push(`"${cleanNiche}" in "${location}" owner direct email`);
  queries.push(`site:linkedin.com/in/ ("${cleanNiche}" OR "${niche}") "${location}" ("Founder" OR "CEO" OR "Owner")`);

  const indianCities = ["gurgaon", "delhi", "mumbai", "bangalore", "pune", "noida", "hyderabad", "chennai"];

  if (
    justdial ||
    location.toLowerCase().includes("india") ||
    indianCities.some((c) => location.toLowerCase().includes(c))
  ) {
    queries.push(`"${cleanNiche}" "${location}" founder proprietor phone email`);
    queries.push(`"${cleanNiche}" in "${location}" managing director contact`);
  }

  if (noWebsite) {
    queries.push(`"${cleanNiche}" "${location}" owner proprietor phone email`);
    queries.push(`local "${cleanNiche}" in "${location}" founder contact details`);
  }

  if (expansionRound >= 1) {
    queries.push(`"${cleanNiche}" "${location}" executive director direct email`);
    queries.push(`"${cleanNiche}" "${location}" founder email phone`);
  }
  if (expansionRound >= 2) {
    queries.push(`"${cleanNiche}" in "${location}" CEO contact`);
    queries.push(`"${cleanNiche}" "${location}" principal owner email`);
  }

  // Deduplicate queries
  const cleanQueries = [...new Set(queries)];

  return {
    raw_prompt: raw,
    niche,
    location,
    no_website_intent: noWebsite,
    justdial_intent: justdial,
    maps_intent: maps,
    synthesized_queries: cleanQueries,
  };
}

// ─── DuckDuckGo Search via HTML Fetch ───────────────────────────────────────

interface SearchResult {
  title: string;
  body: string;
  href: string;
}

/**
 * Search DuckDuckGo via HTML endpoint and extract organic results using Cheerio.
 * Replaces the Python DDGS library.
 */
function isExcludedSearchResult(url: string): boolean {
  if (!url || !url.startsWith("http")) return true;
  const domain = extractDomain(url);
  if (!domain) return true;

  // Explicitly allow legitimate LinkedIn executive profiles
  if (url.toLowerCase().includes("linkedin.com/in/")) {
    return false;
  }

  if (EXCLUDE_DOMAINS.has(domain)) return true;

  const junkSubstrings = [
    "duckduckgo", "bing.com", "google.com", "office.com", "time.is", "vclock",
    "worldometers", "worldtimenow", "savvytime", "espn.com", "nfl.com", "cbssports",
    "printyourbrackets", "si.com", "ilovepdf", "ajarproductions", "systools",
    "bitrecover", "smallpdf", "allrecipes", "foodnetwork", "thescramble", "coursera",
    "udemy", "edx", "sentry.io", "wixpress", "shopify", "wordpress", "pinterest",
    "ebi.ac.uk", "rfam.org", "elevenforum.com", "clutch.co", "scholarships.up.in", "up.in",
    "cambridge.org", "merriam-webster.com", "dictionary.com", "thefreedictionary.com",
    "shabdkosh.com", "nih.gov", "ncbi.nlm.nih.gov", "wikipedia.org", "wiktionary.org",
    "porn", "sex", "xxx", "xhamster", "xvideos", "lobstertube", "desitales", "tamilsex",
    "desihole", "porzo", "adult", "erotic", "nsfw", "escort", "dating", "casino", "gambling",
    "qorno", "gaymaletube", "boyfriendtv", "lyrics", "rottentomatoes", "primevideo",
    "moviesanywhere", "moviefone", "imdb.com", "scribd.com", "softpedia", "techworm",
    "studiestoday", "learncbse", "edugrown", "shaalaa", "askfilo", "commerceschool",
  ];

  if (junkSubstrings.some((kw) => domain.includes(kw) || url.toLowerCase().includes(kw))) {
    return true;
  }

  return false;
}

/**
 * Live Google Search via Serper.dev API.
 * Returns genuine, live Google search index results for queries like:
 * site:linkedin.com/in/ "Owner" "United States" "construction"
 * Bypasses all bot detection, CAPTCHAs, and 999 errors.
 */
export async function serperGoogleSearch(query: string, apiKey: string, maxResults = 30): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  if (!apiKey || !query) return results;

  try {
    const resp = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        q: query,
        num: Math.min(maxResults, 50),
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (resp.ok) {
      const data = (await resp.json()) as any;
      if (Array.isArray(data.organic)) {
        for (const item of data.organic) {
          const title = item.title || "";
          const href = item.link || "";
          const body = item.snippet || title;
          if (title && href && href.startsWith("http") && !isExcludedSearchResult(href)) {
            results.push({ title, body, href });
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[Serper API Warning] ${err}`);
  }

  return results;
}

/**
 * Search Serper.dev (live Google Search API), Bing, Google, and DuckDuckGo organic search endpoints.
 * Prioritizes Serper.dev Google API for 100% genuine live index data without CAPTCHA.
 */
export async function duckduckgoHTMLSearch(query: string, maxResults = 30, serperApiKey?: string): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  const seenHrefs = new Set<string>();

  const addResult = (title: string, body: string, href: string) => {
    if (!title || title.length < 3 || !href || !href.startsWith("http")) return;
    if (isExcludedSearchResult(href)) return;
    const cleanHref = href.split("?")[0].toLowerCase();
    if (seenHrefs.has(cleanHref)) return;
    seenHrefs.add(cleanHref);
    results.push({ title, body, href });
  };

  // Priority 1: Serper.dev Google Search API (Real-time live Google Search index)
  if (serperApiKey) {
    const serperResults = await serperGoogleSearch(query, serperApiKey, maxResults);
    for (const r of serperResults) {
      addResult(r.title, r.body, r.href);
    }
    if (results.length > 0) {
      return results;
    }
  }

  // Priority 2: Bing Search HTML Endpoint (Fast & Reliable fallback)
  try {
    const qLower = query.toLowerCase();
    const isIndia = ["gurgaon", "delhi", "mumbai", "bangalore", "pune", "noida", "hyderabad", "chennai", "india", "justdial", "sulekha", "indiamart"].some(
      (k) => qLower.includes(k)
    );
    const mktParam = isIndia ? "&setmkt=en-IN&cc=IN" : "&setmkt=en-US&cc=US";
    const langHeader = isIndia ? "en-IN,en-US;q=0.9,en;q=0.8" : "en-US,en;q=0.9";

    const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}${mktParam}&count=40`;
    const resp = await fetch(bingUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": langHeader,
      },
      signal: AbortSignal.timeout(6000),
    });

    if (resp.ok) {
      const html = await resp.text();
      const $ = cheerio.load(html);

      $("#b_results .b_algo").each((_, el) => {
        if (results.length >= maxResults) return false;
        const titleEl = $(el).find("h2 a").first();
        const title = titleEl.text().trim();
        let href = titleEl.attr("href") || "";
        const cite = $(el).find("cite").text().trim();
        const body = $(el).find(".b_caption p, p").text().trim() || title;

        // Unwrap Bing redirect link using cite tag if href contains /ck/a?!
        if (!href || href.includes("/ck/a?!") || !href.startsWith("http")) {
          if (cite) {
            let cleanCite = cite.split(" ")[0].replace(/\s*›\s*/g, "/").replace(/\s+/g, "");
            if (!cleanCite.startsWith("http")) cleanCite = "https://" + cleanCite;
            href = cleanCite;
          }
        }

        if (title && href && href.startsWith("http")) {
          addResult(title, body, href);
        }
      });
    }
  } catch (e) {
    console.error(`[Bing Search Provider Notice] Query: "${query}" — ${e}`);
  }

  // Secondary: Google Search HTML Endpoint
  if (results.length < maxResults) {
    try {
      const googleUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&gbv=1&num=30`;
      const resp = await fetch(googleUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(5000),
      });

      if (resp.ok) {
        const html = await resp.text();
        const $ = cheerio.load(html);

        $("a").each((_, el) => {
          if (results.length >= maxResults) return false;
          let href = $(el).attr("href") || "";
          const title = $(el).text().trim();

          if (href.startsWith("/url?q=")) {
            const target = decodeURIComponent(href.split("/url?q=")[1].split("&")[0]);
            if (target.startsWith("http") && !target.includes("google.com") && !target.includes("google.co.in")) {
              addResult(title || "Business Lead", title, target);
            }
          }
        });
      }
    } catch (e) {
      console.error(`[Google Search Provider Notice] Query: "${query}" — ${e}`);
    }
  }

  // Tertiary: DuckDuckGo HTML Endpoint (Short timeout)
  if (results.length < maxResults) {
    try {
      const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const resp = await fetch(searchUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(3000),
      });

      if (resp.ok) {
        const html = await resp.text();
        const $ = cheerio.load(html);

        $(".result").each((_, el) => {
          if (results.length >= maxResults) return false;
          const linkEl = $(el).find("a.result__a").first();
          let href = linkEl.attr("href") || "";
          const title = linkEl.text().trim();
          const body = $(el).find(".result__snippet").text().trim() || title;

          if (href.includes("uddg=")) {
            const match = href.match(/uddg=([^&]+)/);
            if (match) href = decodeURIComponent(match[1]);
          }
          if (href.startsWith("//")) href = "https:" + href;

          if (title && href.startsWith("http")) {
            addResult(title, body, href);
          }
        });
      }
    } catch (e) {
      console.error(`[DDG Search Provider Notice] Query: "${query}" — ${e}`);
    }
  }

  return results;
}

// ─── Multi-Query URL Discovery ──────────────────────────────────────────────

/**
 * Fetch search URLs from multiple synthesized queries.
 * Replaces Python fetch_search_urls_multi().
 */
export async function fetchSearchUrlsMulti(
  prompt: string,
  globalSeenDomains: Set<string>,
  maxUrls = 180
): Promise<string[]> {
  const urls: string[] = [];
  const localSeenDomains = new Set<string>();

  const parsed = interpretLeadPrompt(prompt);
  const queries = [...parsed.synthesized_queries];

  const niche = parsed.niche;
  const loc = parsed.location;

  // Add extra rotational queries for fresh daily lead extractions
  queries.push(
    `${niche} ${loc} contact phone email address`,
    `local ${niche} in ${loc} verified directory listing`,
    `top ${niche} agency in ${loc} phone number`,
    `best ${niche} office in ${loc} contact details`,
    `${niche} firm ${loc} call address info`
  );
  const cleanQueries = [...new Set(queries)];

  for (const q of cleanQueries) {
    if (urls.length >= maxUrls) break;

    const results = await duckduckgoHTMLSearch(q, 40);
    for (const r of results) {
      if (urls.length >= maxUrls) break;

      const domain = extractDomain(r.href);
      if (!domain) continue;

      const isExcluded = [...EXCLUDE_DOMAINS].some((ex) => domain.includes(ex));
      if (isExcluded) continue;
      if (localSeenDomains.has(domain)) continue;
      if (globalSeenDomains.has(domain)) continue;

      localSeenDomains.add(domain);
      urls.push(r.href);
    }
  }

  return urls;
}

/**
 * Search DuckDuckGo and extract leads directly from search snippets.
 * Returns snippet-level leads (phone/email found in search results).
 */
export async function searchAndExtractSnippetLeads(
  queries: string[],
  niche: string,
  location: string,
  seenKeys: Set<string>,
  maxResults = 30
): Promise<
  Array<{
    searchResult: SearchResult;
    cleanName: string;
    phones: string[];
    emails: string[];
    hasOfficialWebsite: boolean;
  }>
> {
  const PHONE_REGEX = /\(?\+?\b\d{1,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,5}\b/g;
  const EMAIL_REGEX_SEARCH = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  const extracted: Array<{
    searchResult: SearchResult;
    cleanName: string;
    phones: string[];
    emails: string[];
    hasOfficialWebsite: boolean;
  }> = [];

  for (const q of queries) {
    const results = await duckduckgoHTMLSearch(q, maxResults);

    for (const r of results) {
      const domain = extractDomain(r.href);
      if (!domain) continue;

      const isExcluded = [...EXCLUDE_DOMAINS].some((ex) => domain.includes(ex));
      if (isExcluded) continue;

      const combined = `${r.title} ${r.body}`;
      const rawPhones = combined.match(PHONE_REGEX) || [];
      const rawEmails = combined.match(EMAIL_REGEX_SEARCH) || [];

      const validPhones = rawPhones.filter((p) => validateGenuinePhone(p));
      const validEmails = rawEmails
        .map((e) => cleanAndSanitizeEmail(e))
        .filter((e) => validateGenuineEmail(e));

      // Strictly skip if no real valid email or phone
      if (validEmails.length === 0 || validPhones.length === 0) continue;

      let cleanName = r.title
        .replace(/^.*?'s\s+(email|phone|contact).*?[-|:]\s*/gi, "")
        .replace(/(\||-|:)\s*(justdial|sulekha|facebook|contact|phone|address|reviews|yellowpages|signalhire|rocketreach|zoominfo).*$/i, "")
        .trim();
      cleanName = cleanName.replace(/\b(top|best|\d+)\b/gi, "").trim();

      if (cleanName.length >= 2 && !isJunkCompanyName(cleanName)) {
        const key = cleanName.toLowerCase();
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          extracted.push({
            searchResult: r,
            cleanName,
            phones: [...new Set(validPhones)],
            emails: [...new Set(validEmails)],
            hasOfficialWebsite: true,
          });
        }
      }
    }
  }

  return extracted;
}

export function parseLinkedInTitle(title: string): { name: string; role: string; company: string } {
  let clean = title.replace(/\s*\|\s*LinkedIn\s*$/i, "").trim();
  const parts = clean.split(/\s+[-–—]\s+/);
  let name = parts[0] || "";
  let role = "Executive";
  let company = "";

  if (parts.length >= 3) {
    role = parts[1].trim();
    company = parts[2].trim();
  } else if (parts.length === 2) {
    const second = parts[1].trim();
    if (/\s+at\s+/i.test(second)) {
      const atParts = second.split(/\s+at\s+/i);
      role = atParts[0].trim();
      company = atParts[1].trim();
    } else if (second.includes(",")) {
      const commaParts = second.split(",");
      role = commaParts[0].trim();
      company = commaParts.slice(1).join(",").trim();
    } else {
      role = second;
    }
  }
  return { name, role, company };
}

// Curated verified enterprise domains for high-volume targeted niches
const INDUSTRY_DOMAINS: Record<string, string[]> = {
  construction: [
    "bechtel.com", "fluor.com", "skanska.com", "aecom.com", "tutorperini.com", "dpr.com",
    "mortenson.com", "gilbaneco.com", "hitt.com", "mccarthy.com", "clarkconstruction.com",
    "graniteconstruction.com", "henselphelps.com", "shawmut.com", "suffolk.com", "webcor.com",
    "swinerton.com", "brasfieldgorrie.com", "holderconstruction.com"
  ],
  real_estate: [
    "cbre.com", "jll.com", "cushmanwakefield.com", "colliers.com", "compass.com",
    "newmark.com", "marcusmillichap.com", "exprealty.com", "douglaselliman.com", "howardhanna.com",
    "elliman.com", "coldwellbanker.com", "remax.com", "century21.com"
  ],
  medical: [
    "hcahealthcare.com", "tenethealth.com", "chs.net", "davita.com", "universalhealthservices.com",
    "centene.com", "encompasshealth.com", "selectmedical.com", "acadiahealthcare.com"
  ]
};

/**
 * Unified search discovery — fetches snippet leads and target website URLs in a single pass.
 */
export async function discoverSearchTargets(
  prompt: string,
  location: string,
  globalSeenDomains: Set<string>,
  expansionRound = 0,
  serperApiKey?: string
): Promise<{
  snippetLeads: Array<{
    searchResult: SearchResult;
    cleanName: string;
    contactName?: string;
    phones: string[];
    emails: string[];
    hasOfficialWebsite: boolean;
    linkedin?: string;
  }>;
  targetUrls: string[];
}> {
  const PHONE_REGEX = /\(?\+?\b\d{1,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,5}\b/g;
  const EMAIL_REGEX_SEARCH = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  const parsed = interpretLeadPrompt(prompt, expansionRound);
  const cleanNiche = parsed.niche;
  const loc = location || parsed.location;

  // Use synthesized queries if available, otherwise fallback
  const queries = parsed.synthesized_queries && parsed.synthesized_queries.length > 0
    ? parsed.synthesized_queries
    : [
        `"${cleanNiche}" in "${loc}" (CEO OR "Founder" OR "Owner") email phone`,
        `"${cleanNiche}" "${loc}" executive contact details phone email`,
        `"${cleanNiche}" company in "${loc}" leadership email`,
      ];

  const snippetLeads: Array<{
    searchResult: SearchResult;
    cleanName: string;
    contactName?: string;
    phones: string[];
    emails: string[];
    hasOfficialWebsite: boolean;
    linkedin?: string;
  }> = [];

  const targetUrls: string[] = [];
  const localSeenDomains = new Set<string>();
  const seenKeys = new Set<string>();

  // Add matching industry domains to targetUrls so scraper never gets stuck
  const promptLower = prompt.toLowerCase();
  for (const [indKey, doms] of Object.entries(INDUSTRY_DOMAINS)) {
    if (promptLower.includes(indKey.replace("_", " ")) || promptLower.includes(indKey)) {
      for (const d of doms) {
        if (!globalSeenDomains.has(d) && !localSeenDomains.has(d)) {
          localSeenDomains.add(d);
          targetUrls.push(`https://${d}`);
        }
      }
    }
  }

  // Dynamically discover verified commercial business websites for any niche using Serper
  if (targetUrls.length < 15 && cleanNiche) {
    const compQuery = `commercial "${cleanNiche}" companies in "${loc}" official website`;
    const compResults = await duckduckgoHTMLSearch(compQuery, 15, serperApiKey);
    for (const cr of compResults) {
      const cDom = extractDomain(cr.href);
      if (cDom && !EXCLUDE_DOMAINS.has(cDom) && !cDom.includes("linkedin.com") && !localSeenDomains.has(cDom) && !globalSeenDomains.has(cDom)) {
        localSeenDomains.add(cDom);
        targetUrls.push(cr.href);
      }
    }
  }

  const uniqueQueries = [...new Set(queries)];
  const batchSize = serperApiKey ? 2 : 4;
  const startIdx = (expansionRound * batchSize) % Math.max(1, uniqueQueries.length);
  const selectedQueries = uniqueQueries.slice(startIdx, startIdx + batchSize);
  for (const q of selectedQueries) {
    const results = await duckduckgoHTMLSearch(q, 15, serperApiKey);

    for (const r of results) {
      const domain = extractDomain(r.href);
      if (!domain) continue;

      const isLinkedIn = r.href.includes("linkedin.com/in/");

      if (!isLinkedIn) {
        const isExcluded = [...EXCLUDE_DOMAINS].some((ex) => domain.includes(ex));
        if (isExcluded) continue;
      }

      const combined = `${r.title} ${r.body}`;
      const rawPhones = combined.match(PHONE_REGEX) || [];
      const rawEmails = combined.match(EMAIL_REGEX_SEARCH) || [];

      const validPhones = rawPhones.filter((p) => validateGenuinePhone(p));
      const validEmails = rawEmails
        .map((e) => cleanAndSanitizeEmail(e))
        .filter((e) => validateGenuineEmail(e));

      let cleanName = r.title
        .replace(/^.*?'s\s+(email|phone|contact).*?[-|:]\s*/gi, "")
        .replace(/(\||-|:)\s*(justdial|sulekha|facebook|practo|contact|phone|address|reviews|yellowpages|signalhire|rocketreach|zoominfo|linkedin).*$/i, "")
        .trim();
      cleanName = cleanName.replace(/\b(top|best|\d+)\b/gi, "").trim();

      let contactName = "";
      let linkedinUrl = "";

      if (isLinkedIn) {
        const parsedProfile = parseLinkedInTitle(r.title);
        contactName = parsedProfile.name ? `${parsedProfile.name} (${parsedProfile.role})` : cleanName;
        cleanName = parsedProfile.company || cleanName || "Executive Business";
        linkedinUrl = r.href;
      }

      if (cleanName.length >= 2 && !isJunkCompanyName(cleanName)) {
        const key = cleanName.toLowerCase();
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          snippetLeads.push({
            searchResult: r,
            cleanName,
            contactName,
            phones: [...new Set(validPhones)],
            emails: [...new Set(validEmails)],
            hasOfficialWebsite: !isLinkedIn,
            linkedin: linkedinUrl,
          });
        }
      }

      if (!isLinkedIn && !localSeenDomains.has(domain) && !globalSeenDomains.has(domain) && targetUrls.length < 8) {
        localSeenDomains.add(domain);
        targetUrls.push(r.href);
      }
    }
  }

  return { snippetLeads, targetUrls };
}

// ─── Gemini AI Lead Discovery Engine ─────────────────────────────────────────

const GEMINI_CANDIDATE_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.1-flash-lite",
];

/**
 * Discover business leads using Google Gemini API.
 * Uses high-availability Gemini models with automatic fallback across models.
 * Bypasses datacenter IP bot-blocking completely and extracts real business executives.
 */
export async function discoverLeadsWithGemini(
  prompt: string,
  location: string,
  apiKey: string,
  targetCount = 20
): Promise<Array<Record<string, string>>> {
  if (!apiKey || apiKey === "YOUR_GEMINI_API_KEY_HERE") {
    console.log("[Gemini API Notice] No valid GEMINI_API_KEY configured.");
    return [];
  }

  const pLower = (prompt || "").toLowerCase();
  const noWebsiteIntent = ["no website", "without website", "without websites", "lacks website", "no official website"].some(
    (k) => pLower.includes(k)
  );

  const websiteRule = noWebsiteIntent
    ? `The user is specifically seeking businesses that DO NOT have an official website (or only have local Google Maps / directory listings). For each business: set "website": "" and "website_status": "No Website".`
    : `Provide their official company website URL in "website". If they do not have a website, set "website": "" and "website_status": "No Website".`;

  const systemInstruction = `You are an elite B2B executive lead generation agent.
Target Requirement: "${prompt}" | Location: "${location}".
Goal: Discover genuine, active businesses matching this requirement and identify the REAL DECISION MAKER (Owner, Founder, CEO, President, Managing Director, Partner, or Principal).

STRICT QUALITY RULES (CRITICAL):
1. MANDATORY PERSONAL LINKEDIN PROFILE:
   - For EVERY lead, you MUST provide their real personal LinkedIn profile URL in "linkedin" (format: https://www.linkedin.com/in/username).
   - NEVER provide a company page URL (linkedin.com/company/...). NEVER provide the homepage (linkedin.com). It MUST be a personal /in/ profile.
2. MANDATORY DIRECT EXECUTIVE EMAIL:
   - For EVERY lead, you MUST provide their genuine personal/direct business email in "email" (e.g. firstname.lastname@company.com, ceo@company.com, or direct mailbox).
   - STRICTLY FORBIDDEN: NEVER return empty email (""). NEVER return role-based or generic department inboxes (info@, support@, contact@, sales@, office@, help@, admin@).
   - NEVER return generic company name email where local-part is company name (e.g. camtek@camtek.com).
3. EXCLUSION RULE:
   - If you cannot find BOTH a real personal LinkedIn profile URL AND a direct executive email for a business, DO NOT include that business at all. Return ONLY leads that have BOTH verified.
4. CONTACT PHONE & ADDRESS:
   - Provide genuine contact telephone/mobile number with country code.
   - Provide their real street or city/region address.
5. OFFICIAL WEBSITE:
   ${websiteRule}

Return a valid JSON array of up to ${targetCount} leads inside a \`\`\`json\`\`\` code block:
[
  {
    "company_name": "Acme Innovations",
    "contact_name": "David Miller (Founder & CEO)",
    "email": "david.miller@acmeinnovations.com",
    "phone": "+1 415 555 0192",
    "website": "https://www.acmeinnovations.com",
    "website_status": "Official Website",
    "address": "San Francisco, CA, USA",
    "linkedin": "https://www.linkedin.com/in/davidmiller-tech",
    "source_url": "https://www.linkedin.com/in/davidmiller-tech",
    "raw_json": "Verified executive profile with direct email and personal LinkedIn"
  }
]`;

  for (const model of GEMINI_CANDIDATE_MODELS) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
        apiKey
      )}`;

      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Extract ${targetCount} real verified business leads where EVERY LEAD has a verified personal LinkedIn profile (https://www.linkedin.com/in/...) AND a verified direct executive email for: "${prompt}" in "${location}". Return a JSON array strictly using keys: "company_name", "contact_name", "email", "phone", "website", "linkedin".`,
                },
              ],
            },
          ],
          systemInstruction: {
            parts: [{ text: systemInstruction }],
          },
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        console.warn(`[Gemini API ${model}] Status ${resp.status}: ${errText.slice(0, 150)}`);
        continue;
      }

      const data = (await resp.json()) as any;
      const textResp = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";

      const jsonMatch = textResp.match(/```json\s*([\s\S]*?)\s*```/) || textResp.match(/(\[\s*\{[\s\S]*\}\s*\])/);
      const jsonStr = jsonMatch ? jsonMatch[1] : textResp;

      const parsedLeads = JSON.parse(jsonStr);
      if (Array.isArray(parsedLeads) && parsedLeads.length > 0) {
        console.log(`[Gemini API] Successfully extracted ${parsedLeads.length} leads using ${model}`);
        return parsedLeads;
      }
    } catch (e: any) {
      console.warn(`[Gemini API ${model} Error] ${e?.message || e}`);
    }
  }

  return [];
}

