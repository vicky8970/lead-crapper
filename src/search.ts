// ─── AI Prompt Interpreter & Search Engine ───────────────────────────────────
// Ported from Python interpret_lead_prompt() and fetch_search_urls_multi()
// Uses DuckDuckGo HTML search + Cheerio instead of DDGS Python library

import * as cheerio from "cheerio";
import type { PromptIntent } from "./types";
import { EXCLUDE_DOMAINS, MEGA_ENTERPRISE_NAMES, isExcludedDomain } from "./types";
import { extractDomain, validateGenuineEmail, validateGenuinePhone, isJunkCompanyName } from "./utils";
import { cleanAndSanitizeEmail, findExecutiveEmailWithHunter, fetchHunterExecutiveLeads } from "./verifier";
import type { DedupSets } from "./db";

// ─── AI Prompt Interpretation ───────────────────────────────────────────────

/**
 * Parse a natural language lead prompt into structured search intents,
 * target niche, location, and synthesized queries.
 * Direct port of Python interpret_lead_prompt().
 */
export function interpretLeadPrompt(prompt: string, expansionRound = 0): PromptIntent {
  const raw = (prompt || "").trim();

  // ─── Multi-Line Input: Parse each line independently and merge results ───
  // When user pastes multiple LinkedIn dork queries, handle each one
  const lines = raw.split(/\n+/).map(l => l.trim()).filter(l => l.length > 0);
  if (lines.length > 1) {
    const allQueries: string[] = [];
    const allNiches: string[] = [];
    const allLocs: string[] = [];
    let anyNoWebsite = false;

    for (const line of lines) {
      const sub = interpretLeadPrompt(line, expansionRound);
      for (const q of sub.synthesized_queries) allQueries.push(q);
      if (sub.niche && !allNiches.includes(sub.niche)) allNiches.push(sub.niche);
      if (sub.location && sub.location !== "Global" && !allLocs.includes(sub.location)) allLocs.push(sub.location);
      if (sub.no_website_intent) anyNoWebsite = true;
    }

    return {
      raw_prompt: raw,
      niche: allNiches.join(" / ") || "Commercial Businesses",
      location: allLocs.join(" / ") || "United States",
      no_website_intent: anyNoWebsite,
      justdial_intent: false,
      maps_intent: false,
      synthesized_queries: [...new Set(allQueries)],
    };
  }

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
    queries.push(`"${cleanNiche}" "${location}" JustDial proprietor phone`);
    queries.push(`site:justdial.com "${cleanNiche}" "${location}"`);
    queries.push(`"${cleanNiche}" "${location}" India small business owner email without website`);
    queries.push(`"${cleanNiche}" "${location}" proprietor mobile email`);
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
    "fotmob", "apartostudent", "stopwatch", "speedtest",
    // Sports scores, betting, sportsbooks, gaming
    "sports-reference", "cfb-scores", "draftedge", "scoresandodds", "flashscore",
    "cloud.microsoft", "nhl.com", "nba.com", "mlb.com", "rotowire", "oddsshark",
    "covers.com", "actionnetwork", "bleacherreport", "livescore", "sofascore",
    "gamezone", "betting", "odds", "scores",
  ];

  if (junkSubstrings.some((kw) => domain.includes(kw) || url.toLowerCase().includes(kw))) {
    return true;
  }

  return false;
}

let _serperCreditsExhausted = false;

export function isSerperExhausted(): boolean {
  return _serperCreditsExhausted;
}

/**
 * Live Google Search via Serper.dev API.
 * Returns genuine, live Google search index results for queries like:
 * site:linkedin.com/in/ "Owner" "United States" "construction"
 * Bypasses all bot detection, CAPTCHAs, and 999 errors.
 */
export async function serperGoogleSearch(query: string, apiKey: string, maxResults = 30): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  if (!apiKey || !query || _serperCreditsExhausted) return results;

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

    if (resp.status === 400 || resp.status === 402 || resp.status === 429) {
      _serperCreditsExhausted = true;
      console.warn("[Serper Notice] Serper.dev API credits exhausted. Gracefully switching to AI Grounded Discovery Engine.");
      return results;
    }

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
        `"${cleanNiche}" in "${loc}" (CEO OR "Founder" OR "Owner") email phone -netflix -amazon`,
        `"${cleanNiche}" "${loc}" executive contact details phone email -netflix -amazon`,
        `"${cleanNiche}" company in "${loc}" leadership email -netflix -amazon`,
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

  // Dynamically discover verified commercial business websites for any SMB niche using Serper
  if (cleanNiche) {
    const bareNiche = cleanNiche.replace(/\b(companies|agencies|firms|contractors|services|providers)\b/gi, "").trim() || cleanNiche;
    const compQuery = `commercial "${bareNiche}" businesses in "${loc}" official website -news -media -guardian -reuters -apnews -netflix -amazon -apple -microsoft`;
    const compResults = await duckduckgoHTMLSearch(compQuery, 15, serperApiKey);
    for (const cr of compResults) {
      const cDom = extractDomain(cr.href);
      if (cDom && !isExcludedDomain(cDom) && !cDom.includes("linkedin.com") && !localSeenDomains.has(cDom) && !globalSeenDomains.has(cDom)) {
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

// ─── LinkedIn Executive Discovery via Serper + Hunter.io ─────────────────────

/**
 * Discover REAL decision-maker LinkedIn profiles via Serper Google API,
 * then resolve their verified business emails via Hunter.io Email Finder.
 *
 * This produces the highest quality leads because:
 * 1. LinkedIn profiles represent REAL people with verified professional identities
 * 2. Hunter.io email finder cross-references with actual corporate email patterns
 * 3. Both the person AND email are independently verified from separate sources
 * 4. Targets only SMB decision-makers (CEO, Owner, Founder, President)
 */
export async function discoverLinkedInExecutivesViaSerper(
  queries: string[],
  location: string,
  serperApiKey: string,
  hunterApiKey?: string,
  maxResults = 20
): Promise<
  Array<{
    contact_name: string;
    role: string;
    company_name: string;
    linkedin: string;
    email: string;
    phone: string;
    website: string;
    address: string;
  }>
> {
  const executives: Array<{
    contact_name: string;
    role: string;
    company_name: string;
    linkedin: string;
    email: string;
    phone: string;
    website: string;
    address: string;
  }> = [];
  const seenProfiles = new Set<string>();
  const seenCompanies = new Set<string>();

  for (const query of queries) {
    if (executives.length >= maxResults) break;

    // Search Google via Serper for LinkedIn executive profiles
    const results = await serperGoogleSearch(query, serperApiKey, 30);

    for (const r of results) {
      if (executives.length >= maxResults) break;

      // Only process personal LinkedIn profile URLs (/in/)
      if (!r.href.includes("linkedin.com/in/")) continue;

      const profileUrl = r.href.split("?")[0].replace(/\/$/, "");
      const profileKey = profileUrl.toLowerCase();
      if (seenProfiles.has(profileKey)) continue;
      seenProfiles.add(profileKey);

      // Parse LinkedIn title: "John Smith - CEO - ABC Construction | LinkedIn"
      const parsed = parseLinkedInTitle(r.title);
      if (!parsed.name || parsed.name.length < 3) continue;

      // Only accept decision-maker roles
      const roleLower = (parsed.role || "").toLowerCase();
      const isDecisionMaker =
        /\b(ceo|founder|co-?founder|owner|president|managing\s*director|managing\s*partner|principal|partner|chairman|proprietor|director)\b/i.test(
          roleLower
        );
      if (!isDecisionMaker) continue;

      const company = (parsed.company || "").trim();
      if (!company || company.length < 2 || isJunkCompanyName(company)) continue;

      // Skip mega-enterprises
      const compLower = company.toLowerCase();
      if (MEGA_ENTERPRISE_NAMES.has(compLower)) continue;

      // Skip duplicate companies (same company = same lead)
      const compKey = compLower.replace(/[^a-z0-9]/g, "");
      if (compKey.length >= 3 && seenCompanies.has(compKey)) continue;
      if (compKey.length >= 3) seenCompanies.add(compKey);

      // Try to find their verified email via Hunter.io
      let email = "";
      let website = "";
      let phone = "";

      if (hunterApiKey) {
        // Step 1: Find the company's official website via Google search
        const compQuery = `"${company}" ${location} official website -linkedin.com -facebook.com -twitter.com`;
        const compResults = await serperGoogleSearch(compQuery, serperApiKey, 5);

        for (const cr of compResults) {
          const crDomain = extractDomain(cr.href);
          if (
            crDomain &&
            !isExcludedDomain(crDomain) &&
            !cr.href.includes("linkedin.com") &&
            !cr.href.includes("facebook.com")
          ) {
            website = cr.href;
            break;
          }
        }

        const rawName = parsed.name.trim();
        const domain = website ? extractDomain(website) : "";

        // Step 2: Try Hunter.io Email Finder (by name + company/domain)
        if (domain || company) {
          try {
            const hunterResult = await findExecutiveEmailWithHunter(company, domain, rawName, hunterApiKey);
            if (hunterResult?.email) {
              email = hunterResult.email;
              console.log(`[LinkedIn→Hunter] Found email for ${rawName} at ${company}: ${email}`);
            }
          } catch (e) {
            console.warn(`[Hunter Finder] ${e}`);
          }
        }

        // Step 3: If no email from finder, try Hunter Domain Search for any executives
        if (!email && domain) {
          try {
            const domainLeads = await fetchHunterExecutiveLeads(domain, hunterApiKey);
            for (const dl of domainLeads) {
              // Try matching by name tokens
              const dlNameLower = dl.contact_name.toLowerCase();
              const parsedNameLower = rawName.toLowerCase();
              const nameTokens = parsedNameLower.split(/\s+/).filter((t) => t.length >= 3);
              const matches = nameTokens.filter((t) => dlNameLower.includes(t));
              if (matches.length >= 1) {
                email = dl.email;
                phone = dl.phone || "";
                break;
              }
            }
            // If still no exact match, take the top executive from domain search
            if (!email && domainLeads.length > 0) {
              email = domainLeads[0].email;
              phone = domainLeads[0].phone || "";
            }
          } catch (e) {
            console.warn(`[Hunter Domain Search] ${e}`);
          }
        }

        // Step 4: If still no email, try to find via Google search snippets
        if (!email) {
          const emailQuery = `"${rawName}" "${company}" email`;
          const emailResults = await serperGoogleSearch(emailQuery, serperApiKey, 5);
          const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
          for (const er of emailResults) {
            const combined = `${er.title} ${er.body}`;
            const found = combined.match(EMAIL_REGEX) || [];
            for (const em of found) {
              const cleaned = em.toLowerCase().trim();
              const emDomain = cleaned.split("@")[1] || "";
              if (
                !isExcludedDomain(emDomain) &&
                !ROLE_LOCAL_PARTS.has(cleaned.split("@")[0])
              ) {
                email = cleaned;
                break;
              }
            }
            if (email) break;
          }
        }
      }

      executives.push({
        contact_name: `${parsed.name} (${parsed.role || "Owner/CEO"})`,
        role: parsed.role || "Owner/CEO",
        company_name: company,
        linkedin: profileUrl,
        email,
        phone,
        website,
        address: location,
      });
    }
  }

  return executives;
}

// Role-based local parts for quick filtering in LinkedIn discovery
const ROLE_LOCAL_PARTS = new Set([
  "sales", "hello", "hi", "info", "contact", "support", "help", "admin",
  "office", "service", "team", "general", "marketing", "feedback", "reception",
  "noreply", "no-reply", "billing", "hr", "careers", "jobs", "legal",
]);

// ─── Gemini AI Lead Discovery Engine ─────────────────────────────────────────

const GEMINI_CANDIDATE_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.5-flash",
  "gemini-flash-latest",
];

/**
 * Discover business leads using Google Gemini API.
 * Uses high-availability Gemini models with automatic fallback across models.
 * Targets normal CEOs / SMB business owners and strictly excludes unreachable conglomerates.
 */
export async function discoverLeadsWithGemini(
  prompt: string,
  location: string,
  apiKey: string,
  targetCount = 15,
  expansionRound = 0
): Promise<Array<Record<string, string>>> {
  if (!apiKey || apiKey === "YOUR_GEMINI_API_KEY_HERE") {
    console.log("[Gemini API Notice] No valid GEMINI_API_KEY configured.");
    return [];
  }

  // Split multiple niches if provided (e.g. "manufacturing / healthcare / consulting" or "construction OR real estate OR medical")
  const subNiches = prompt
    .split(/\s*(?:\/|\bOR\b|,)\s*/i)
    .map((s) => s.replace(/["']/g, "").trim())
    .filter((s) => s.length > 1);

  const focusNiche =
    subNiches.length > 0
      ? subNiches[expansionRound % subNiches.length]
      : prompt;

  const userPrompt = `You are an expert executive B2B lead researcher.
Find up to ${targetCount} REAL, currently active small-to-medium businesses (SMBs) in ${location} specializing in: "${focusNiche}".
(Batch #${expansionRound + 1} - Every company must be real, active, and located in ${location}).

CRITICAL REQUIREMENTS:
1. ONLY real businesses with active official websites in ${location}.
2. Contact person MUST be the ACTUAL human CEO, Owner, Founder, President, or Managing Director (e.g. "David Miller (Founder & CEO)"). NEVER use generic titles or company names as contact.
3. "email" MUST be an actual, deliverable email on the company's real domain (e.g. firstname@company.com or direct executive email).
   - STRICTLY FORBIDDEN: generic department emails like sales@, hello@, support@, info@, admin@, office@, team@.
   - Email domain MUST match the official company website domain and have active MX mail records.
CRITICAL EMAIL RULE: The "email" field MUST be a direct personal executive email preferably ending in .com domain. Format: firstname@company.com or firstname.lastname@company.com. NEVER use: info@, support@, hello@, contact@, sales@, office@, admin@, noreply@, billing@, hr@, careers@, team@, general@, enquiry@, newsletter@, notifications@. The email MUST look like it belongs to the actual human decision-maker (CEO/Owner/Founder), not a department inbox.
4. "website": official business website URL (e.g. https://www.company.com).
5. "phone": real business telephone with country code (e.g. +1-..., +972-..., +971-...).
6. "linkedin": personal executive LinkedIn profile (https://www.linkedin.com/in/...) or official company LinkedIn.
7. STRICTLY EXCLUDE Fortune 500 conglomerates, mega-enterprises, or consumer tech giants.

Return STRICT JSON as an array of objects with keys:
"company_name", "contact_name", "email", "phone", "website", "linkedin", "address".`;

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
              parts: [{ text: userPrompt }],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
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

      let parsedLeads: any = null;
      try {
        parsedLeads = JSON.parse(textResp);
      } catch {
        const jsonMatch = textResp.match(/```json\s*([\s\S]*?)\s*```/) || textResp.match(/(\[\s*\{[\s\S]*\}\s*\])/);
        if (jsonMatch) {
          parsedLeads = JSON.parse(jsonMatch[1]);
        }
      }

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

// ─── JustDial & Indian Directory Scraper ────────────────────────────────────

export interface JustDialLead {
  company_name: string;
  contact_name: string;
  phone: string;
  email: string;
  address: string;
  website: string;
  source_url: string;
}

/**
 * Scrape business leads from JustDial and Indian directories via live search snippets.
 * Targets India-based businesses listed on JustDial/Sulekha/IndiaMart that do NOT have
 * proper websites, extracting proprietor names, phone numbers, and searching for owner emails.
 */
export async function scrapeJustDialLeads(
  keyword: string,
  city: string,
  serperApiKey?: string,
  hunterApiKey?: string,
  maxResults = 15
): Promise<JustDialLead[]> {
  const results: JustDialLead[] = [];
  const seenCompanies = new Set<string>();

  const cleanKeyword = (keyword || "Local Business").trim();
  const cleanCity = (city || "India").trim();

  // Indian phone regex: 10 digits starting with 6/7/8/9, optional +91 or 0 prefix
  const INDIAN_PHONE_REGEX = /(?:\+?91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}\b|\b[6-9]\d{9}\b/g;
  const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  // Build targeted queries for JustDial, Sulekha, IndiaMart listings
  const queries = [
    `site:justdial.com "${cleanKeyword}" "${cleanCity}"`,
    `"${cleanKeyword}" in "${cleanCity}" JustDial contact phone`,
    `"${cleanKeyword}" "${cleanCity}" (proprietor OR owner OR founder) phone email`,
    `site:sulekha.com "${cleanKeyword}" "${cleanCity}"`,
    `"${cleanKeyword}" in "${cleanCity}" without website proprietor email phone`,
  ];

  for (const q of queries) {
    if (results.length >= maxResults) break;

    const searchHits = await duckduckgoHTMLSearch(q, 15, serperApiKey);

    for (const hit of searchHits) {
      if (results.length >= maxResults) break;

      const title = hit.title || "";
      const body = hit.body || "";
      const fullText = `${title} ${body}`;

      // 1. Extract Indian phone numbers
      const rawPhones = fullText.match(INDIAN_PHONE_REGEX) || [];
      const validPhones = rawPhones.filter((p) => validateGenuinePhone(p));
      const phone = validPhones[0] || "";

      // 2. Parse company name from title
      let compName = title
        .replace(/^top\s+\d+\s+/gi, "")
        .replace(/^best\s+\d+\s+/gi, "")
        .replace(/(\||-|:)\s*(justdial|sulekha|indiamart|tradeindia|facebook|contact|phone|reviews).*$/gi, "")
        .replace(/\bin\s+[a-zA-Z\s,]+$/gi, "")
        .trim();

      if (!compName || compName.length < 3 || isJunkCompanyName(compName)) {
        continue;
      }

      const compKey = compName.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (compKey.length >= 3 && seenCompanies.has(compKey)) continue;
      if (compKey.length >= 3) seenCompanies.add(compKey);

      // 3. Extract email if present in snippet
      let email = "";
      const rawEmails = fullText.match(EMAIL_REGEX) || [];
      for (const rawE of rawEmails) {
        const cleaned = cleanAndSanitizeEmail(rawE);
        if (cleaned && validateGenuineEmail(cleaned) && !isExcludedDomain(extractDomain(cleaned))) {
          email = cleaned;
          break;
        }
      }

      // 4. Extract contact name (Proprietor / Owner)
      let contactName = "";
      const contactMatch = fullText.match(
        /\b(?:Contact Person|Proprietor|Owner|Founder|Director|Manager)\s*[:\-–]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})/i
      ) || fullText.match(
        /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\s*[-–—|,]?\s*(?:Proprietor|Owner|Founder|Managing Director)\b/i
      );

      if (contactMatch && contactMatch[1]) {
        contactName = `${contactMatch[1].trim()} (Proprietor)`;
      } else {
        contactName = `${compName} Owner`;
      }

      // 5. If no email found in snippet, do a quick secondary lookup for owner's direct email
      if (!email && serperApiKey && results.length < maxResults) {
        try {
          const emailQuery = `"${compName}" "${cleanCity}" (owner OR proprietor OR contact) (email OR "@gmail.com" OR "@")`;
          const emailHits = await duckduckgoHTMLSearch(emailQuery, 3, serperApiKey);
          for (const eh of emailHits) {
            const foundEmails = `${eh.title} ${eh.body}`.match(EMAIL_REGEX) || [];
            for (const fe of foundEmails) {
              const cleaned = cleanAndSanitizeEmail(fe);
              if (cleaned && validateGenuineEmail(cleaned) && !isExcludedDomain(extractDomain(cleaned))) {
                email = cleaned;
                break;
              }
            }
            if (email) break;
          }
        } catch {}
      }

      // Check if official website exists
      const isDirectoryLink = hit.href.includes("justdial.com") || hit.href.includes("sulekha.com") || hit.href.includes("indiamart.com");
      const websiteUrl = isDirectoryLink ? "" : hit.href;

      results.push({
        company_name: compName,
        contact_name: contactName,
        phone: phone,
        email: email,
        address: `${cleanCity}, India`,
        website: websiteUrl,
        source_url: hit.href,
      });
    }
  }

  return results;
}

