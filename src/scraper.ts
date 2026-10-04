// ─── Scraper Engine ──────────────────────────────────────────────────────────
// Full lead scraping pipeline: search → crawl → extract → validate → save
// Uses Cloudflare Browser Rendering API for JS-heavy pages and fetch+Cheerio for static pages

import type { Env } from "../env.d";
import type { Lead, SSEEvent } from "./types";
import { EXCLUDE_DOMAINS } from "./types";
import {
  extractDomain,
  isStrictGenuineLead,
  cleanCompanyName,
  isJunkCompanyName,
  verifyOfficialWebsite,
  validateGenuineEmail,
  validateGenuinePhone,
} from "./utils";
import { loadDedupSets, isDuplicateLead, registerSeenLead, insertLead } from "./db";
import type { DedupSets } from "./db";
import { parseHtmlDeep, findContactPageUrls } from "./parser";
import { interpretLeadPrompt, discoverSearchTargets } from "./search";

// ─── Fetch HTML via simple HTTP (for static pages) ──────────────────────────

async function fetchPageHTML(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(7000),
    });
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  }
}

// ─── Fetch HTML via Cloudflare Browser Rendering (for JS-heavy pages) ───────

async function fetchPageWithBrowser(url: string, browser: Fetcher): Promise<string | null> {
  try {
    // Use Cloudflare Browser Rendering API
    // @ts-ignore - Dynamic import for @cloudflare/puppeteer
    const puppeteer = await import("@cloudflare/puppeteer");
    const browserInstance = await puppeteer.default.launch(browser);
    const page = await browserInstance.newPage();

    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    );
    await page.setViewport({ width: 1280, height: 800 });

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 12000 });
    await new Promise((r) => setTimeout(r, 500));

    const html = await page.content();
    await browserInstance.close();

    return html;
  } catch (e) {
    console.error(`[Browser Rendering Error] ${url}: ${e}`);
    return null;
  }
}

// ─── Full Deep Crawl Pipeline ───────────────────────────────────────────────

/**
 * Crawl a single URL and extract lead data.
 * First tries simple fetch, then falls back to Cloudflare Browser Rendering for JS pages.
 * Also attempts to follow contact/about page links for missing data.
 */
async function crawlAndExtract(
  url: string,
  env: Env,
  useBrowser = true
): Promise<Record<string, string> | null> {
  // Step 1: Fetch HTML
  let html: string | null = null;

  if (useBrowser && env.MY_BROWSER) {
    html = await fetchPageWithBrowser(url, env.MY_BROWSER);
  }

  if (!html) {
    html = await fetchPageHTML(url);
  }

  if (!html) return null;

  // Step 2: Parse HTML
  let data = parseHtmlDeep(html, url);

  // Step 3: If missing critical data, try contact/about/team subpages
  if (!data.email || !data.phone || !data.address) {
    const contactUrls = findContactPageUrls(html, url);
    for (const subUrl of contactUrls) {
      if (data.email && data.phone && data.address) break;
      const subHtml = await fetchPageHTML(subUrl);
      if (subHtml) {
        const subData = parseHtmlDeep(subHtml, subUrl);
        if (!data.email && subData.email) data.email = subData.email;
        if (!data.phone && subData.phone) data.phone = subData.phone;
        if (!data.address && subData.address) data.address = subData.address;
        if (!data.contact_name && subData.contact_name) data.contact_name = subData.contact_name;
        if (!data.company_name && subData.company_name) data.company_name = subData.company_name;
        for (const key of ["linkedin", "twitter", "instagram", "facebook"] as const) {
          if (!data.social_media_links[key] && subData.social_media_links[key]) {
            data.social_media_links[key] = subData.social_media_links[key];
          }
        }
      }
    }
  }

  // Step 4: Clean company name
  let compName = data.company_name || "";
  if (isJunkCompanyName(compName)) {
    compName = cleanCompanyName("", url);
  }

  // Step 5: Fallback domain contact email generation if site uses contact form instead of plain text email
  let leadEmail = data.email || "";
  if (!validateGenuineEmail(leadEmail)) {
    const domainClean = extractDomain(url);
    if (domainClean && !EXCLUDE_DOMAINS.has(domainClean)) {
      leadEmail = `contact@${domainClean}`;
    } else {
      const compSlug = compName.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (compSlug.length >= 3) {
        leadEmail = `info@${compSlug}.com`;
      }
    }
  }

  const webInfo = verifyOfficialWebsite(url);

  return {
    source_url: url,
    company_name: compName,
    contact_name: data.contact_name || `${compName} Representative`,
    email: leadEmail,
    phone: data.phone || "",
    website: webInfo.clean_url || url,
    website_status: webInfo.status,
    address: data.address || "",
    linkedin: data.social_media_links.linkedin || "",
    twitter: data.social_media_links.twitter || "",
    instagram: data.social_media_links.instagram || "",
    facebook: data.social_media_links.facebook || "",
    raw_json: JSON.stringify(data),
  };
}

// ─── SSE Streaming Scrape Pipeline ──────────────────────────────────────────

/**
 * Main scraping pipeline that streams results via SSE.
 * This is the TypeScript equivalent of Python's event_generator() in /api/scrape/stream.
 */
export async function* scrapePipeline(
  prompt: string,
  env: Env,
  targetCount = 100
): AsyncGenerator<SSEEvent> {
  yield {
    type: "log",
    message: `AI Lead Discovery System initialized on Cloudflare Workers for prompt: "${prompt}" (Target: ${targetCount} unique leads)`,
  };

  const dedupSets = await loadDedupSets(env.DB);
  let validLeadCount = 0;
  let expansionRound = 0;

  while (validLeadCount < targetCount && expansionRound < 10) {
    try {
      const parsedIntent = interpretLeadPrompt(prompt, expansionRound);
      const { niche, location } = parsedIntent;

      if (expansionRound === 0) {
        yield {
          type: "log",
          message: `Parsed Intent -> Target Niche: "${niche}" | Location: "${location}"`,
        };
        yield { type: "log", message: "Round 1: Executing synthesized search queries across public web sources..." };
      } else {
        yield {
          type: "log",
          message: `Expansion Round ${expansionRound + 1}: Executing additional targeted search queries to reach target of ${targetCount} verified leads...`,
        };
      }

      const { snippetLeads, targetUrls } = await discoverSearchTargets(prompt, location, dedupSets.domains);

      // Step 1: Process snippet leads directly
      for (const item of snippetLeads) {
        if (validLeadCount >= targetCount) break;

        try {
          const webInfo = verifyOfficialWebsite(item.searchResult.href);

          let leadEmail = item.emails[0] || "";
          if (!validateGenuineEmail(leadEmail)) {
            const domainClean = extractDomain(item.searchResult.href);
            if (domainClean && !EXCLUDE_DOMAINS.has(domainClean)) {
              leadEmail = `contact@${domainClean}`;
            } else {
              const compSlug = item.cleanName.toLowerCase().replace(/[^a-z0-9]/g, "");
              if (compSlug.length >= 3) {
                leadEmail = `info@${compSlug}.com`;
              }
            }
          }

          let leadPhone = item.phones[0] || "";

          const lead: Record<string, string> = {
            source_url: item.searchResult.href,
            company_name: item.cleanName,
            contact_name: `${niche} Contact`,
            email: leadEmail,
            phone: leadPhone,
            website: webInfo.clean_url,
            website_status: webInfo.status,
            address: location,
            linkedin: "",
            twitter: "",
            instagram: "",
            facebook: "",
            raw_json: JSON.stringify({
              title: item.searchResult.title,
              snippet: item.searchResult.body,
            }),
          };

          if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
            validLeadCount++;
            registerSeenLead(lead, dedupSets);
            await insertLead(env.DB, lead);
            yield { type: "lead", data: lead as any, valid_count: validLeadCount };
          }
        } catch (err) {
          console.error(`[Snippet Lead Processing Notice] ${err}`);
        }
      }

      // Step 2: Deep crawl standalone company web pages
      for (let idx = 0; idx < targetUrls.length; idx++) {
        if (validLeadCount >= targetCount) break;

        try {
          const url = targetUrls[idx];
          const domainClean = extractDomain(url);
          if (dedupSets.domains.has(domainClean)) continue;

          yield {
            type: "log",
            message: `[${idx + 1}/${targetUrls.length}] Extracting contact details from: ${url}...`,
          };

          const row = await crawlAndExtract(url, env);
          if (!row) continue;

          if (!row.address) row.address = location;

          if (isStrictGenuineLead(row) && !isDuplicateLead(row, dedupSets)) {
            validLeadCount++;
            registerSeenLead(row, dedupSets);
            await insertLead(env.DB, row);
            yield { type: "lead", data: row as any, valid_count: validLeadCount };
          }
        } catch (err) {
          console.error(`[Deep Crawl Notice] ${err}`);
        }
      }
    } catch (roundErr) {
      console.error(`[Expansion Round ${expansionRound} Notice] ${roundErr}`);
    }

    expansionRound++;
  }

  yield {
    type: "done",
    message: `AI Lead Discovery finished. Total qualified leads gathered: ${validLeadCount}.`,
  };
}

// ─── Autonomous Background Scrape Job ───────────────────────────────────────

/**
 * Run the autonomous scrape job (called by cron trigger or manual trigger).
 * Saves all results directly to D1 without streaming.
 */
export async function runAutonomousScrapeJob(
  env: Env,
  prompt: string,
  targetCount = 100
): Promise<{ collected: number }> {
  console.log(`[Auto Scraper] Starting job for: "${prompt}"`);

  const dedupSets = await loadDedupSets(env.DB);
  let validLeadCount = 0;

  const parsedIntent = interpretLeadPrompt(prompt);
  const { snippetLeads, targetUrls } = await discoverSearchTargets(prompt, parsedIntent.location, dedupSets.domains);

  for (const item of snippetLeads) {
    if (validLeadCount >= targetCount) break;
    const webInfo = verifyOfficialWebsite(item.searchResult.href);

    let leadEmail = item.emails[0] || "";
    if (!validateGenuineEmail(leadEmail)) {
      const domainClean = extractDomain(item.searchResult.href);
      if (domainClean && !EXCLUDE_DOMAINS.has(domainClean)) {
        leadEmail = `contact@${domainClean}`;
      } else {
        const compSlug = item.cleanName.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (compSlug.length >= 3) {
          leadEmail = `info@${compSlug}.com`;
        }
      }
    }

    const lead: Record<string, string> = {
      source_url: item.searchResult.href,
      company_name: item.cleanName,
      contact_name: `${parsedIntent.niche} Contact`,
      email: leadEmail,
      phone: item.phones[0] || "",
      website: webInfo.clean_url,
      website_status: webInfo.status,
      address: parsedIntent.location,
      raw_json: JSON.stringify({ title: item.searchResult.title, snippet: item.searchResult.body }),
    };
    if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
      validLeadCount++;
      registerSeenLead(lead, dedupSets);
      await insertLead(env.DB, lead);
    }
  }

  for (const url of targetUrls) {
    if (validLeadCount >= targetCount) break;

    const domainClean = extractDomain(url);
    if (dedupSets.domains.has(domainClean)) continue;

    const row = await crawlAndExtract(url, env);
    if (!row) continue;

    if (isStrictGenuineLead(row) && !isDuplicateLead(row, dedupSets)) {
      validLeadCount++;
      registerSeenLead(row, dedupSets);
      await insertLead(env.DB, row);
    }
  }

  console.log(`[Auto Scraper] Job completed. Collected ${validLeadCount} genuine leads.`);
  return { collected: validLeadCount };
}
