// ─── Scraper Engine ──────────────────────────────────────────────────────────
// Full lead scraping pipeline: search → crawl → extract → validate → save
// Uses Cloudflare Browser Rendering API for JS-heavy pages and fetch+Cheerio for static pages

import type { Env } from "../env.d";
import type { Lead, SSEEvent } from "./types";
import { EXCLUDE_DOMAINS, isExcludedDomain } from "./types";
import {
  extractDomain,
  isStrictGenuineLead,
  cleanCompanyName,
  isJunkCompanyName,
  verifyOfficialWebsite,
  validateGenuineEmail,
  validateGenuinePhone,
  validateLinkedInProfileUrl,
  verifyLinkedInProfileExists,
} from "./utils";
import {
  verifyBusinessEmail,
  cleanAndSanitizeEmail,
  fetchHunterExecutiveLeads,
  findExecutiveEmailWithHunter,
} from "./verifier";
import { loadDedupSets, isDuplicateLead, registerSeenLead, insertLead } from "./db";
import type { DedupSets } from "./db";
import { parseHtmlDeep, findContactPageUrls } from "./parser";
import { interpretLeadPrompt, discoverSearchTargets, discoverLeadsWithGemini, duckduckgoHTMLSearch } from "./search";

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
 * Crawl a single URL and extract genuine executive lead data.
 * First tries simple fetch, then falls back to Cloudflare Browser Rendering for JS pages.
 * Follows leadership, management, team, and contact subpages for real decision-makers.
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

  // Step 3: If missing critical data, search leadership & team subpages
  if (!data.email || !data.phone || !data.contact_name) {
    const contactUrls = findContactPageUrls(html, url);
    for (const subUrl of contactUrls) {
      if (data.email && data.phone && data.contact_name) break;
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
  if (isJunkCompanyName(compName)) return null;

  // Step 5: Verify email (RFC, Non-disposable, Non-placeholder, Live DNS MX records via DoH)
  let leadEmail = cleanAndSanitizeEmail(data.email);
  if (!leadEmail) return null;

  const emailVerification = await verifyBusinessEmail(leadEmail, {
    verifierUrl: env.EMAIL_VERIFIER_URL,
    hunterApiKey: env.HUNTER_API_KEY,
    abstractApiKey: env.ABSTRACT_API_KEY,
    skipSmtpCheck: true,
  });

  if (!emailVerification.is_valid) {
    console.log(`[Verifier] Dropping low-quality or fake email from ${url}: ${leadEmail} (${emailVerification.reason})`);
    return null;
  }
  leadEmail = emailVerification.clean_email;

  // Step 6: Verify phone if available
  let leadPhone = data.phone || "";
  if (leadPhone && !validateGenuinePhone(leadPhone)) {
    leadPhone = "";
  }

  // Step 7: Resolve LinkedIn profile if available
  let linkedinUrl = data.social_media_links.linkedin || "";
  if (!validateLinkedInProfileUrl(linkedinUrl) && env.SERPER_API_KEY) {
    const contactPerson = data.contact_name ? data.contact_name.replace(/\s*\(.*?\)/, "").trim() : "";
    const liQuery = contactPerson 
      ? `site:linkedin.com/in/ "${contactPerson}" "${compName}"`
      : `site:linkedin.com/in/ "${compName}" (CEO OR Founder OR Owner)`;
    const liResults = await duckduckgoHTMLSearch(liQuery, 2, env.SERPER_API_KEY);
    for (const lr of liResults) {
      if (validateLinkedInProfileUrl(lr.href)) {
        linkedinUrl = lr.href;
        break;
      }
    }
  }

  const webInfo = verifyOfficialWebsite(url);

  return {
    source_url: linkedinUrl || url,
    company_name: compName,
    contact_name: data.contact_name || `${compName} Owner/Executive`,
    email: leadEmail,
    phone: leadPhone,
    website: webInfo.clean_url || url,
    website_status: webInfo.status,
    address: data.address || "",
    linkedin: linkedinUrl,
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
    message: `SMB Executive Lead Discovery initialized for requirement: "${prompt}" (Target: ${targetCount} verified decision-makers)`,
  };

  const dedupSets = await loadDedupSets(env.DB);
  let validLeadCount = 0;
  let expansionRound = 0;

  while (validLeadCount < targetCount && expansionRound < 10) {
    let subrequestsUsed = 0;
    const MAX_SUBREQUESTS = 40; // Strictly preserve Cloudflare 50 subrequests limit

    try {
      const parsedIntent = interpretLeadPrompt(prompt, expansionRound);
      const { niche, location } = parsedIntent;

      if (expansionRound === 0) {
        yield {
          type: "log",
          message: `Target Niche: "${niche}" | Location: "${location}" — Filtering for normal CEOs, Owners & Founders (Excluding mega-enterprises)...`,
        };
      } else {
        yield {
          type: "log",
          message: `Expansion Round ${expansionRound + 1}: Executing targeted queries to reach ${targetCount} verified leads...`,
        };
      }

      // ─── Channel 1: High-Speed Gemini Grounded SMB Discovery ────────────────
      if (env.GEMINI_API_KEY && subrequestsUsed < MAX_SUBREQUESTS - 5) {
        subrequestsUsed++;
        yield {
          type: "log",
          message: `Querying AI Grounded Discovery Engine for verified ${niche} business owners in ${location}...`,
        };

        const geminiLeads = await discoverLeadsWithGemini(
          niche,
          location,
          env.GEMINI_API_KEY,
          Math.min(15, targetCount - validLeadCount)
        );

        for (const g of geminiLeads) {
          if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

          try {
            const rawEmail = g.email || "";
            if (!rawEmail) continue;

            subrequestsUsed++;
            const emailVerification = await verifyBusinessEmail(rawEmail, {
              skipSmtpCheck: true,
            });

            if (!emailVerification.is_valid) continue;

            const webUrl = g.website || "";
            const webInfo = verifyOfficialWebsite(webUrl);

            let liUrl = g.linkedin || "";
            if (liUrl && !validateLinkedInProfileUrl(liUrl)) {
              liUrl = "";
            }

            const rawPhone = g.phone || "";
            const hasValidPhone = validateGenuinePhone(rawPhone);

            const lead: Record<string, string> = {
              source_url: liUrl || webUrl || `https://${extractDomain(webUrl) || "lead.local"}`,
              company_name: g.company_name || cleanCompanyName("", webUrl),
              contact_name: g.contact_name || `${g.company_name} Owner/CEO`,
              email: emailVerification.clean_email,
              phone: hasValidPhone ? rawPhone : "",
              website: webInfo.clean_url,
              website_status: webInfo.status,
              address: g.address || location,
              linkedin: liUrl,
              twitter: "",
              instagram: "",
              facebook: "",
              raw_json: JSON.stringify(g),
            };

            if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
              validLeadCount++;
              registerSeenLead(lead, dedupSets);
              await insertLead(env.DB, lead);

              yield {
                type: "log",
                message: `[Verified Decision Maker] ${lead.company_name} | ${lead.contact_name} | ${lead.email} | ${lead.phone || "Phone on file"}`,
              };
              yield { type: "lead", data: lead as any, valid_count: validLeadCount };
            }
          } catch (leadErr) {
            console.warn(`[Lead Processing Warning] ${leadErr}`);
          }
        }
      }

      // ─── Channel 2: Google Serper.dev Targeted Live Search ──────────────────
      if (validLeadCount < targetCount && subrequestsUsed < MAX_SUBREQUESTS - 5) {
        subrequestsUsed += 2;
        const { snippetLeads, targetUrls } = await discoverSearchTargets(
          prompt,
          location,
          dedupSets.domains,
          expansionRound,
          env.SERPER_API_KEY
        );

        // Process snippet leads (with email & phone)
        for (const item of snippetLeads) {
          if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

          try {
            const webInfo = verifyOfficialWebsite(item.searchResult.href);
            const isLinkedInProfile = item.searchResult.href.includes("linkedin.com/in/");
            let linkedinUrl = item.linkedin || (isLinkedInProfile ? item.searchResult.href : "");

            let cleanEmail = cleanAndSanitizeEmail(item.emails[0]);

            // If snippet doesn't have an email but has company name and Serper is available
            if (!cleanEmail && env.SERPER_API_KEY && item.cleanName && subrequestsUsed < MAX_SUBREQUESTS - 3) {
              subrequestsUsed++;
              const compContactQuery = `"${item.cleanName}" "${location}" email OR contact OR phone`;
              const compResults = await duckduckgoHTMLSearch(compContactQuery, 3, env.SERPER_API_KEY);
              for (const cr of compResults) {
                const emailsFound = (cr.body || "").match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
                for (const em of emailsFound) {
                  const cleaned = cleanAndSanitizeEmail(em);
                  if (cleaned && !isExcludedDomain(extractDomain(cleaned))) {
                    cleanEmail = cleaned;
                    break;
                  }
                }
                if (cleanEmail) break;
              }
            }

            if (!cleanEmail) continue;

            subrequestsUsed++;
            const emailVerification = await verifyBusinessEmail(cleanEmail, {
              skipSmtpCheck: true,
            });
            if (!emailVerification.is_valid) continue;

            const rawPhone = item.phones[0] || "";
            const hasValidPhone = validateGenuinePhone(rawPhone);

            const lead: Record<string, string> = {
              source_url: linkedinUrl || item.searchResult.href,
              company_name: item.cleanName,
              contact_name: item.contactName || `${item.cleanName} Owner/CEO`,
              email: emailVerification.clean_email,
              phone: hasValidPhone ? rawPhone : "",
              website: isLinkedInProfile ? "" : webInfo.clean_url,
              website_status: isLinkedInProfile ? "LinkedIn Profile" : webInfo.status,
              address: location,
              linkedin: linkedinUrl,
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
              yield {
                type: "log",
                message: `[Verified Search Lead] ${lead.company_name} | ${lead.contact_name} | Email: ${lead.email}`,
              };
              yield { type: "lead", data: lead as any, valid_count: validLeadCount };
            }
          } catch (err) {
            console.error(`[Snippet Lead Notice] ${err}`);
          }
        }

        // ─── Channel 3: Deep Crawl Target SMB Websites ────────────────────────
        for (let idx = 0; idx < targetUrls.length; idx++) {
          if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS - 3) break;

          try {
            const url = targetUrls[idx];
            const targetDom = extractDomain(url);
            if (!targetDom || isExcludedDomain(targetDom)) continue;

            subrequestsUsed += 2;
            yield {
              type: "log",
              message: `Analyzing business website & leadership contacts: ${url}...`,
            };

            const row = await crawlAndExtract(url, env);
            if (row) {
              if (!row.address) row.address = location;

              if (isStrictGenuineLead(row) && !isDuplicateLead(row, dedupSets)) {
                validLeadCount++;
                registerSeenLead(row, dedupSets);
                await insertLead(env.DB, row);
                yield {
                  type: "log",
                  message: `[Verified Web Lead] ${row.company_name} | ${row.contact_name} | Email: ${row.email} | Phone: ${row.phone || "N/A"}`,
                };
                yield { type: "lead", data: row as any, valid_count: validLeadCount };
              }
            }
          } catch (crawlErr) {
            console.warn(`[Crawl Notice] ${crawlErr}`);
          }
        }
      }

      if (subrequestsUsed >= MAX_SUBREQUESTS) {
        yield {
          type: "log",
          message: `[Batch Status] Batch complete with ${validLeadCount}/${targetCount} leads. Advancing to next batch...`,
        };
        break;
      }
    } catch (roundErr) {
      yield { type: "log", message: `[Extraction Notice]: ${roundErr}` };
      console.error(`[Extraction Round Notice] ${roundErr}`);
    }

    expansionRound++;
  }

  yield {
    type: "done",
    message: `Lead Discovery finished. Total genuine decision-maker leads collected: ${validLeadCount}.`,
  };
}

// ─── Autonomous Background Scrape Job ───────────────────────────────────────

/**
 * Run the autonomous scrape job (called by cron trigger or manual trigger).
 * Saves verified leads directly to D1 without streaming.
 */
export async function runAutonomousScrapeJob(
  env: Env,
  prompt: string,
  targetCount = 100
): Promise<{ collected: number }> {
  console.log(`[Auto Scraper] Starting verified executive job for: "${prompt}"`);

  const dedupSets = await loadDedupSets(env.DB);
  let validLeadCount = 0;

  const parsedIntent = interpretLeadPrompt(prompt);
  const { niche, location } = parsedIntent;

  // Channel 1: Gemini Grounded SMB Discovery
  if (env.GEMINI_API_KEY) {
    try {
      const geminiLeads = await discoverLeadsWithGemini(
        niche,
        location,
        env.GEMINI_API_KEY,
        Math.min(20, targetCount)
      );

      for (const g of geminiLeads) {
        if (validLeadCount >= targetCount) break;

        const rawEmail = g.email || "";
        if (!rawEmail) continue;

        const emailVerification = await verifyBusinessEmail(rawEmail, {
          skipSmtpCheck: true,
        });
        if (!emailVerification.is_valid) continue;

        const webUrl = g.website || "";
        const webInfo = verifyOfficialWebsite(webUrl);
        let liUrl = g.linkedin || "";
        if (liUrl && !validateLinkedInProfileUrl(liUrl)) liUrl = "";

        const rawPhone = g.phone || "";
        const hasValidPhone = validateGenuinePhone(rawPhone);

        const lead: Record<string, string> = {
          source_url: liUrl || webUrl || `https://${extractDomain(webUrl) || "lead.local"}`,
          company_name: g.company_name || cleanCompanyName("", webUrl),
          contact_name: g.contact_name || `${g.company_name} Owner/CEO`,
          email: emailVerification.clean_email,
          phone: hasValidPhone ? rawPhone : "",
          website: webInfo.clean_url,
          website_status: webInfo.status,
          address: g.address || location,
          linkedin: liUrl,
          raw_json: JSON.stringify(g),
        };

        if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
          validLeadCount++;
          registerSeenLead(lead, dedupSets);
          await insertLead(env.DB, lead);
        }
      }
    } catch (e) {
      console.warn(`[Auto Scraper Gemini Warning] ${e}`);
    }
  }

  // Channel 2: Search Discovery
  if (validLeadCount < targetCount) {
    try {
      const { snippetLeads, targetUrls } = await discoverSearchTargets(prompt, location, dedupSets.domains, 0, env.SERPER_API_KEY);

      for (const item of snippetLeads) {
        if (validLeadCount >= targetCount) break;

        const cleanEmail = cleanAndSanitizeEmail(item.emails[0]);
        if (!cleanEmail) continue;

        const emailVerification = await verifyBusinessEmail(cleanEmail, { skipSmtpCheck: true });
        if (!emailVerification.is_valid) continue;

        const webInfo = verifyOfficialWebsite(item.searchResult.href);
        const isLinkedInProfile = item.searchResult.href.includes("linkedin.com/in/");
        const liUrl = item.linkedin || (isLinkedInProfile ? item.searchResult.href : "");

        const lead: Record<string, string> = {
          source_url: liUrl || item.searchResult.href,
          company_name: item.cleanName,
          contact_name: item.contactName || `${item.cleanName} Owner/CEO`,
          email: emailVerification.clean_email,
          phone: item.phones[0] || "",
          website: isLinkedInProfile ? "" : webInfo.clean_url,
          website_status: isLinkedInProfile ? "LinkedIn Profile" : webInfo.status,
          address: location,
          linkedin: liUrl,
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
        const row = await crawlAndExtract(url, env);
        if (row && isStrictGenuineLead(row) && !isDuplicateLead(row, dedupSets)) {
          validLeadCount++;
          registerSeenLead(row, dedupSets);
          await insertLead(env.DB, row);
        }
      }
    } catch (e) {
      console.warn(`[Auto Scraper Search Warning] ${e}`);
    }
  }

  console.log(`[Auto Scraper] Verified job completed. Collected ${validLeadCount} verified genuine leads.`);
  return { collected: validLeadCount };
}
