// ─── AI Prompt Interpreter & Search Engine ───────────────────────────────────
// Ported from Python interpret_lead_prompt() and fetch_search_urls_multi()
// Uses DuckDuckGo HTML search + Cheerio instead of DDGS Python library

import * as cheerio from "cheerio";
import type { PromptIntent } from "./types";
import { EXCLUDE_DOMAINS } from "./types";
import { extractDomain } from "./utils";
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

  // Synthesize aggressive search queries
  const queries: string[] = [];
  queries.push(`${raw} contact email phone`);
  queries.push(`${cleanNiche} in ${location} official website contact us`);
  queries.push(`${cleanNiche} company ${location} phone email address`);
  queries.push(`top ${cleanNiche} agency ${location} contact email`);
  queries.push(`${cleanNiche} ${location} owner founder contact email`);
  queries.push(`${cleanNiche} ${location} CEO managing director email phone`);
  queries.push(`${cleanNiche} in ${location} linkedin profile email`);

  queries.push(`${cleanNiche} ${location} justdial contact email phone number`);
  queries.push(`${cleanNiche} ${location} sulekha phone number email`);
  queries.push(`${cleanNiche} ${location} indiamart company email phone`);
  queries.push(`${cleanNiche} ${location} yellowpages listing phone email`);

  const indianCities = ["gurgaon", "delhi", "mumbai", "bangalore", "pune", "noida", "hyderabad", "chennai"];

  if (
    justdial ||
    location.toLowerCase().includes("india") ||
    indianCities.some((c) => location.toLowerCase().includes(c))
  ) {
    queries.push(`${niche} ${location} justdial contact phone number address email`);
    queries.push(`${niche} in ${location} phone number email info`);
    queries.push(`property dealer broker ${location} call phone email`);
    queries.push(`${niche} ${location} tradeindia email phone contact`);
  }

  if (noWebsite) {
    queries.push(`${niche} ${location} contact phone address directory email`);
    queries.push(`local ${niche} in ${location} contact details phone email`);
    queries.push(`${niche} ${location} google maps business phone email`);
  }

  if (expansionRound >= 1) {
    queries.push(`${cleanNiche} ${location} office address contact number`);
    queries.push(`verified ${niche} list in ${location} phone email`);
    queries.push(`${niche} ${location} founder linkedin contact`);
    queries.push(`${cleanNiche} companies in ${location} email directory`);
  }
  if (expansionRound >= 2) {
    queries.push(`all ${niche} in ${location} contact number`);
    queries.push(`${niche} ${location} area code phone email directory`);
    queries.push(`reliable ${niche} in ${location} with email`);
    queries.push(`trusted ${niche} ${location} call email address`);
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

  if (EXCLUDE_DOMAINS.has(domain)) return true;

  const junkSubstrings = [
    "duckduckgo", "bing.com", "google.com", "office.com", "time.is", "vclock",
    "worldometers", "worldtimenow", "savvytime", "espn.com", "nfl.com", "cbssports",
    "printyourbrackets", "si.com", "ilovepdf", "ajarproductions", "systools",
    "bitrecover", "smallpdf", "allrecipes", "foodnetwork", "thescramble", "coursera",
    "udemy", "edx", "sentry.io", "wixpress", "shopify", "wordpress", "pinterest",
  ];

  if (junkSubstrings.some((kw) => domain.includes(kw) || url.toLowerCase().includes(kw))) {
    return true;
  }

  return false;
}

/**
 * Search Bing, Google, and DuckDuckGo organic search endpoints using Cheerio.
 * Filters out ad links, trending topics, footers, and non-business domains.
 * Prioritizes Bing and Google on Cloudflare Workers for high reliability without CAPTCHA.
 */
async function duckduckgoHTMLSearch(query: string, maxResults = 30): Promise<SearchResult[]> {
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

  // Primary: Bing Search HTML Endpoint (Fast & Highly Reliable on Cloudflare Workers)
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
      const combined = `${r.title} ${r.body}`;
      const phones = combined.match(PHONE_REGEX) || [];
      const emails = combined.match(EMAIL_REGEX_SEARCH) || [];

      let cleanName = r.title
        .replace(/(\||-|:)\s*(justdial|sulekha|facebook|contact|phone|address|reviews|yellowpages).*$/i, "")
        .trim();
      cleanName = cleanName.replace(/\b(top|best|\d+)\b/gi, "").trim();

      if (cleanName.length >= 3 && (phones.length > 0 || emails.length > 0)) {
        const key = cleanName.toLowerCase();
        if (!seenKeys.has(key)) {
          seenKeys.add(key);

          const domain = extractDomain(r.href);
          const isDirectory = [...EXCLUDE_DOMAINS].some((ex) => domain.includes(ex));

          extracted.push({
            searchResult: r,
            cleanName,
            phones: [...new Set(phones)],
            emails: [...new Set(emails)],
            hasOfficialWebsite: !isDirectory,
          });
        }
      }
    }
  }

  return extracted;
}

/**
 * Unified search discovery — fetches snippet leads and target website URLs in a single pass.
 */
export async function discoverSearchTargets(
  prompt: string,
  location: string,
  globalSeenDomains: Set<string>
): Promise<{
  snippetLeads: Array<{
    searchResult: SearchResult;
    cleanName: string;
    phones: string[];
    emails: string[];
    hasOfficialWebsite: boolean;
  }>;
  targetUrls: string[];
}> {
  const PHONE_REGEX = /\(?\+?\b\d{1,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,5}\b/g;
  const EMAIL_REGEX_SEARCH = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  const parsed = interpretLeadPrompt(prompt);
  const cleanNiche = parsed.niche;
  const loc = location || parsed.location;

  const queries = [
    `${cleanNiche} in ${loc} phone email`,
    `${cleanNiche} ${loc} contact details phone`,
    `${cleanNiche} company ${loc} address phone email`,
  ];

  const snippetLeads: Array<{
    searchResult: SearchResult;
    cleanName: string;
    phones: string[];
    emails: string[];
    hasOfficialWebsite: boolean;
  }> = [];

  const targetUrls: string[] = [];
  const localSeenDomains = new Set<string>();
  const seenKeys = new Set<string>();

  for (const q of [...new Set(queries)]) {
    const results = await duckduckgoHTMLSearch(q, 30);

    for (const r of results) {
      const domain = extractDomain(r.href);
      if (!domain) continue;

      const combined = `${r.title} ${r.body}`;
      const phones = combined.match(PHONE_REGEX) || [];
      const emails = combined.match(EMAIL_REGEX_SEARCH) || [];

      let cleanName = r.title
        .replace(/(\||-|:)\s*(justdial|sulekha|facebook|practo|contact|phone|address|reviews|yellowpages).*$/i, "")
        .trim();
      cleanName = cleanName.replace(/\b(top|best|\d+)\b/gi, "").trim();

      const isExcluded = [...EXCLUDE_DOMAINS].some((ex) => domain.includes(ex));

      if (cleanName.length >= 3 && (phones.length > 0 || emails.length > 0)) {
        const key = cleanName.toLowerCase();
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          snippetLeads.push({
            searchResult: r,
            cleanName,
            phones: [...new Set(phones)],
            emails: [...new Set(emails)],
            hasOfficialWebsite: !isExcluded,
          });
        }
      }

      if (!isExcluded && !localSeenDomains.has(domain) && !globalSeenDomains.has(domain)) {
        localSeenDomains.add(domain);
        targetUrls.push(r.href);
      }
    }
  }

  return { snippetLeads, targetUrls };
}

// ─── Gemini AI Search Grounding Lead Discovery Engine ───────────────────────

/**
 * Discover business leads using Google Gemini API with Google Search Grounding.
 * Connects directly to Google's live real-time search index via Gemini 2.0 Flash.
 * Bypasses Cloudflare datacenter IP bot-blocking completely.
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

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(
    apiKey
  )}`;

  const systemInstruction = `You are an elite lead generation scraper. Find verified, genuine business leads matching requirement: "${prompt}". Location: "${location}".
Extract real-world business listings from your live search tools.
Return a valid JSON array containing up to ${targetCount} unique lead objects.
Each lead object MUST have:
- "company_name": (string, clean company name)
- "contact_name": (string, contact person or founder/owner name)
- "email": (string, ONLY real, publicly listed official email address found on the web or website contact page. Leave as "" if no official email address is publicly listed. Do NOT guess or generate fake emails like contact@domain.com)
- "phone": (string, E.164 formatted phone number with country code, e.g. +91 98100 12345 or +44 20 7946 0192)
- "website": (string, official website URL or "" if directory listing only)
- "website_status": (string, "Official Website" or "No Website (Web Dev Prospect)")
- "address": (string, physical office location or city, state)
- "source_url": (string, source web URL or directory link)
- "raw_json": (string, short snippet description of the business)

IMPORTANT: Return ONLY a raw JSON array inside a \`\`\`json \`\`\` code block. Do NOT include extra conversational text outside the JSON code block.`;

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Extract ${targetCount} real verified business leads for requirement: "${prompt}" in "${location}".`,
              },
            ],
          },
        ],
        tools: [{ googleSearch: {} }],
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      console.error(`[Gemini API Error] Status ${resp.status}: ${errText.slice(0, 300)}`);
      return [];
    }

    const data = (await resp.json()) as any;
    const textResp = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";

    const jsonMatch = textResp.match(/```json\s*([\s\S]*?)\s*```/) || textResp.match(/(\[\s*\{[\s\S]*\}\s*\])/);
    const jsonStr = jsonMatch ? jsonMatch[1] : textResp;

    const parsedLeads = JSON.parse(jsonStr);
    if (Array.isArray(parsedLeads)) {
      return parsedLeads;
    }
  } catch (e) {
    console.error(`[Gemini API Extraction Notice] ${e}`);
  }

  return [];
}

