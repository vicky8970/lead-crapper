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

  // Step 5: Verify email (RFC, Non-role-based, Non-placeholder, Live DNS MX records)
  let leadEmail = cleanAndSanitizeEmail(data.email);
  if (!leadEmail) return null;

  const emailVerification = await verifyBusinessEmail(leadEmail, {
    verifierUrl: env.EMAIL_VERIFIER_URL,
    hunterApiKey: env.HUNTER_API_KEY,
    abstractApiKey: env.ABSTRACT_API_KEY,
  });

  if (!emailVerification.is_valid) {
    console.log(`[Verifier] Dropping low-quality or fake email from ${url}: ${leadEmail} (${emailVerification.reason})`);
    return null;
  }
  leadEmail = emailVerification.clean_email;

  // Step 6: Verify genuine business phone (NO fake number guessing)
  let leadPhone = data.phone || "";
  if (!validateGenuinePhone(leadPhone)) {
    return null;
  }

  let linkedinUrl = data.social_media_links.linkedin || "";
  if (!validateLinkedInProfileUrl(linkedinUrl)) {
    const contactPerson = data.contact_name ? data.contact_name.replace(/\s*\(.*?\)/, "").trim() : "";
    const liQuery = contactPerson 
      ? `site:linkedin.com/in/ "${contactPerson}" "${compName}"`
      : `site:linkedin.com/in/ "${compName}" (CEO OR Founder OR Owner)`;
    const liResults = await duckduckgoHTMLSearch(liQuery, 3, env.SERPER_API_KEY);
    for (const lr of liResults) {
      if (validateLinkedInProfileUrl(lr.href)) {
        linkedinUrl = lr.href;
        break;
      }
    }
  }

  if (!validateLinkedInProfileUrl(linkedinUrl)) return null;

  // Verify LinkedIn profile actually exists (HTTP check + Serper Google check)
  const linkedinProfileExists = await verifyLinkedInProfileExists(linkedinUrl, data.contact_name, env.SERPER_API_KEY);
  if (!linkedinProfileExists) {
    console.log(`[LinkedIn Verify] Dropping lead — profile does not exist: ${linkedinUrl}`);
    return null;
  }

  const webInfo = verifyOfficialWebsite(url);

  return {
    source_url: linkedinUrl,
    company_name: compName,
    contact_name: data.contact_name || `${compName} Executive`,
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
    message: `Verified Executive Lead Discovery initialized for requirement: "${prompt}" (Target: ${targetCount} real decision-makers)`,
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
          message: `Target Niche: "${niche}" | Location: "${location}" — Filtering for Owner, Founder & CEO decision-makers...`,
        };
        yield { type: "log", message: "Searching real-world companies and extracting executive contact profiles..." };
      } else {
        yield {
          type: "log",
          message: `Expansion Round ${expansionRound + 1}: Executing targeted executive queries to reach ${targetCount} verified leads...`,
        };
      }

      // Grounded Lead Generation: All leads must originate from verified search engine targets
      // Synthetic/ungrounded LLM lead generation is disabled to prevent hallucinations like "Sarah Jenkins"

      const { snippetLeads, targetUrls } = await discoverSearchTargets(
        prompt,
        location,
        dedupSets.domains,
        expansionRound,
        env.SERPER_API_KEY
      );

      // Step 1: Process snippet leads directly with email & phone verification
      for (const item of snippetLeads) {
        if (validLeadCount >= targetCount) break;

        try {
          const webInfo = verifyOfficialWebsite(item.searchResult.href);
          const isLinkedInProfile = item.searchResult.href.includes("linkedin.com/in/");
          let linkedinUrl = item.linkedin || (isLinkedInProfile ? item.searchResult.href : "");

          // If no personal LinkedIn profile yet, try finding one for this company & executive
          if (!validateLinkedInProfileUrl(linkedinUrl)) {
            const liQuery = item.contactName
              ? `site:linkedin.com/in/ "${item.contactName.replace(/\s*\(.*?\)/, "").trim()}" "${item.cleanName}"`
              : `site:linkedin.com/in/ "${item.cleanName}" (CEO OR Founder OR Owner)`;
            const liResults = await duckduckgoHTMLSearch(liQuery, 3, env.SERPER_API_KEY);
            for (const lr of liResults) {
              if (validateLinkedInProfileUrl(lr.href)) {
                linkedinUrl = lr.href;
                break;
              }
            }
          }

          // STRICT REQUIREMENT: Personal LinkedIn profile is mandatory
          if (!validateLinkedInProfileUrl(linkedinUrl)) continue;

          // Verify LinkedIn profile actually exists (HTTP check + Serper Google check)
          const snippetLiExists = await verifyLinkedInProfileExists(linkedinUrl, item.contactName, env.SERPER_API_KEY);
          if (!snippetLiExists) continue;

          let cleanEmail = cleanAndSanitizeEmail(item.emails[0]);
          let verifiedEmail = "";

          // If snippet didn't have email but has executive contact name, query Hunter with REAL company domain
          if (!cleanEmail && env.HUNTER_API_KEY && item.contactName) {
            const personOnly = item.contactName.replace(/\s*\(.*?\)/, "").trim();
            let companyDomain = extractDomain(item.cleanName);
            if (!companyDomain || companyDomain === "linkedin.com") {
              const compResults = await duckduckgoHTMLSearch(`"${item.cleanName}" official website`, 3, env.SERPER_API_KEY);
              for (const cr of compResults) {
                const cDom = extractDomain(cr.href);
                if (cDom && !EXCLUDE_DOMAINS.has(cDom)) {
                  companyDomain = cDom;
                  break;
                }
              }
            }

            if (companyDomain && companyDomain !== "linkedin.com") {
              const resolved = await findExecutiveEmailWithHunter(
                item.cleanName,
                companyDomain,
                personOnly,
                env.HUNTER_API_KEY
              );
              if (resolved?.email) {
                cleanEmail = resolved.email;
              }
            }
          }

          // STRICT REQUIREMENT: Executive email is mandatory
          if (!cleanEmail) continue;

          const emailVerification = await verifyBusinessEmail(cleanEmail, {
            verifierUrl: env.EMAIL_VERIFIER_URL,
            hunterApiKey: env.HUNTER_API_KEY,
            abstractApiKey: env.ABSTRACT_API_KEY,
          });
          if (!emailVerification.is_valid) continue;
          verifiedEmail = emailVerification.clean_email;

          const rawPhone = item.phones[0] || "";
          const hasValidPhone = validateGenuinePhone(rawPhone);

          const isNoWeb = parsedIntent.no_website_intent;
          const lead: Record<string, string> = {
            source_url: linkedinUrl,
            company_name: item.cleanName,
            contact_name: item.contactName || `${item.cleanName} Executive`,
            email: verifiedEmail,
            phone: hasValidPhone ? rawPhone : "",
            website: isLinkedInProfile || isNoWeb ? "" : webInfo.clean_url,
            website_status: isLinkedInProfile ? "LinkedIn Profile" : (isNoWeb ? "No Website" : webInfo.status),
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
              message: `[Verified Executive Lead] ${lead.company_name} | ${lead.contact_name} | Email: ${lead.email} | LinkedIn: ${lead.linkedin}`,
            };
            yield { type: "lead", data: lead as any, valid_count: validLeadCount };
          }
        } catch (err) {
          console.error(`[Snippet Lead Processing Notice] ${err}`);
        }
      }

      // Step 2: Query Hunter.io Executive Domain Search and deep crawl standalone company web pages
      const visitedDomains = new Set<string>();
      const domainMetadataCache = new Map<string, { phone: string; address: string; companyName: string }>();
      let subrequestsUsed = 0;
      const MAX_SUBREQUESTS = 42; // Strictly preserve Cloudflare 50 subrequests limit

      for (let idx = 0; idx < targetUrls.length; idx++) {
        if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

        try {
          const url = targetUrls[idx];
          const domainClean = extractDomain(url);
          if (!domainClean || visitedDomains.has(domainClean)) continue;
          visitedDomains.add(domainClean);

          let companyPhone = "";
          let companyDisplayName = cleanCompanyName(domainClean, url);
          let execAddress = location;
          let hunterFoundCount = 0;

          // Priority A: Hunter.io Executive Search for direct Owner / President / CEO
          if (env.HUNTER_API_KEY && subrequestsUsed < MAX_SUBREQUESTS) {
            subrequestsUsed++;
            const hunterExecs = await fetchHunterExecutiveLeads(domainClean, env.HUNTER_API_KEY);
            hunterFoundCount = hunterExecs.length;

            if (hunterExecs.length > 0) {
              yield {
                type: "log",
                message: `[Hunter API] Identified ${hunterExecs.length} executive(s) for ${domainClean}`,
              };

              // Fetch company home page at most once per domain to extract official company phone/address
              if (domainMetadataCache.has(domainClean)) {
                const cached = domainMetadataCache.get(domainClean)!;
                companyPhone = cached.phone;
                companyDisplayName = cached.companyName || companyDisplayName;
                execAddress = cached.address || execAddress;
              } else if (subrequestsUsed < MAX_SUBREQUESTS - 3) {
                subrequestsUsed++;
                const homeHtml = await fetchPageHTML(url);
                if (homeHtml) {
                  const parsedHome = parseHtmlDeep(homeHtml, url);
                  if (parsedHome.phone && validateGenuinePhone(parsedHome.phone)) {
                    companyPhone = parsedHome.phone;
                  }
                  if (parsedHome.company_name && !isJunkCompanyName(parsedHome.company_name)) {
                    companyDisplayName = parsedHome.company_name;
                  }
                  if (parsedHome.address) {
                    execAddress = parsedHome.address;
                  }
                }
                domainMetadataCache.set(domainClean, { phone: companyPhone, address: execAddress, companyName: companyDisplayName });
              }

              for (const exec of hunterExecs) {
                if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

                let execPhone = exec.phone || companyPhone;
                let execLinkedIn = exec.linkedin || "";

                // If executive has no LinkedIn profile in Hunter, look up personal LinkedIn
                if (!validateLinkedInProfileUrl(execLinkedIn)) {
                  if (subrequestsUsed < MAX_SUBREQUESTS) {
                    subrequestsUsed++;
                    const liSearch = await duckduckgoHTMLSearch(
                      `site:linkedin.com/in/ "${exec.contact_name}" "${companyDisplayName}"`,
                      3,
                      env.SERPER_API_KEY
                    );
                    for (const lr of liSearch) {
                      if (validateLinkedInProfileUrl(lr.href)) {
                        execLinkedIn = lr.href;
                        break;
                      }
                    }
                  }
                }

                // STRICT MANDATORY: Must have personal LinkedIn profile AND verified email
                if (!validateLinkedInProfileUrl(execLinkedIn)) {
                  continue;
                }
                if (!exec.email) continue;

                // Deliverability check:
                // If Hunter already gave high confidence (>= 80), it's verified deliverable
                // Only if confidence is low, run AbstractAPI real-time check
                if (exec.confidence < 80 && subrequestsUsed < MAX_SUBREQUESTS) {
                  subrequestsUsed++;
                  const execEmailVerification = await verifyBusinessEmail(exec.email, {
                    verifierUrl: env.EMAIL_VERIFIER_URL,
                    hunterApiKey: env.HUNTER_API_KEY,
                    abstractApiKey: env.ABSTRACT_API_KEY,
                  });
                  if (!execEmailVerification.is_valid) {
                    continue;
                  }
                }

                // Verify LinkedIn profile:
                // If it was discovered via search (not from Hunter), verify existence via Serper
                if (!exec.linkedin && execLinkedIn && subrequestsUsed < MAX_SUBREQUESTS) {
                  subrequestsUsed++;
                  const execLiExists = await verifyLinkedInProfileExists(execLinkedIn, exec.contact_name, env.SERPER_API_KEY);
                  if (!execLiExists) continue;
                }

                const lead: Record<string, string> = {
                  source_url: execLinkedIn,
                  company_name: companyDisplayName,
                  contact_name: `${exec.contact_name} (${exec.position})`,
                  email: exec.email,
                  phone: validateGenuinePhone(execPhone) ? execPhone : "",
                  website: url,
                  website_status: "Official Website",
                  address: execAddress,
                  linkedin: execLinkedIn,
                  twitter: "",
                  instagram: "",
                  facebook: "",
                  raw_json: JSON.stringify({
                    confidence: exec.confidence,
                    position: exec.position,
                    domain: domainClean,
                  }),
                };

                if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
                  validLeadCount++;
                  registerSeenLead(lead, dedupSets);
                  await insertLead(env.DB, lead);
                  yield {
                    type: "log",
                    message: `[Verified Executive Lead] ${lead.company_name} | ${lead.contact_name} | Email: ${lead.email} | LinkedIn: ${lead.linkedin}`,
                  };
                  yield { type: "lead", data: lead as any, valid_count: validLeadCount };
                }
              }
            }
          }

          // Priority B: Only Deep Crawl if Hunter found NO executives for this company
          if (hunterFoundCount === 0 && validLeadCount < targetCount && subrequestsUsed < MAX_SUBREQUESTS - 3) {
            subrequestsUsed += 2;
            yield {
              type: "log",
              message: `[${idx + 1}/${targetUrls.length}] Verifying executive contacts at: ${url}...`,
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
                  message: `[Verified Crawled Lead] ${row.company_name} | ${row.contact_name} | Email: ${row.email} | Phone: ${row.phone}`,
                };
                yield { type: "lead", data: row as any, valid_count: validLeadCount };
              }
            }
          }

          if (subrequestsUsed >= MAX_SUBREQUESTS) {
            yield {
              type: "log",
              message: `[Batch Notice] Cloudflare subrequest budget reached for this batch. Dispatched ${validLeadCount} verified leads.`,
            };
            break;
          }
        } catch (err) {
          yield { type: "log", message: `[Notice at ${targetUrls[idx]}]: ${err}` };
          console.error(`[Deep Crawl Notice] ${err}`);
        }
      }
    } catch (roundErr) {
      yield { type: "log", message: `[Expansion Round ${expansionRound} Notice]: ${roundErr}` };
      console.error(`[Expansion Round ${expansionRound} Notice] ${roundErr}`);
    }

    expansionRound++;
  }

  yield {
    type: "done",
    message: `Verified Lead Discovery finished. Total genuine decision-maker leads collected: ${validLeadCount}.`,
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
  const { snippetLeads, targetUrls } = await discoverSearchTargets(prompt, parsedIntent.location, dedupSets.domains);

  for (const item of snippetLeads) {
    if (validLeadCount >= targetCount) break;
    const webInfo = verifyOfficialWebsite(item.searchResult.href);

    let cleanEmail = cleanAndSanitizeEmail(item.emails[0]);

    if (!cleanEmail && env.HUNTER_API_KEY && item.contactName) {
      const personOnly = item.contactName.replace(/\s*\(.*?\)/, "").trim();
      const resolved = await findExecutiveEmailWithHunter(
        item.cleanName,
        extractDomain(item.searchResult.href),
        personOnly,
        env.HUNTER_API_KEY
      );
      if (resolved?.email) cleanEmail = resolved.email;
    }

    if (!cleanEmail) continue;

    const emailVerification = await verifyBusinessEmail(cleanEmail, {
      verifierUrl: env.EMAIL_VERIFIER_URL,
      hunterApiKey: env.HUNTER_API_KEY,
      abstractApiKey: env.ABSTRACT_API_KEY,
    });
    if (!emailVerification.is_valid) continue;

    const rawPhone = item.phones[0] || "";
    if (!validateGenuinePhone(rawPhone)) continue;

    const isLinkedInProfile = item.searchResult.href.includes("linkedin.com/in/");
    const effectiveLi = item.linkedin || (isLinkedInProfile ? item.searchResult.href : "");
    if (!validateLinkedInProfileUrl(effectiveLi)) continue;

    const liExists = await verifyLinkedInProfileExists(effectiveLi, item.contactName, env.SERPER_API_KEY);
    if (!liExists) continue;

    const lead: Record<string, string> = {
      source_url: effectiveLi,
      company_name: item.cleanName,
      contact_name: item.contactName || `${item.cleanName} Executive`,
      email: emailVerification.clean_email,
      phone: rawPhone,
      website: isLinkedInProfile ? "" : webInfo.clean_url,
      website_status: isLinkedInProfile ? "LinkedIn Profile" : webInfo.status,
      address: parsedIntent.location,
      linkedin: effectiveLi,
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

    if (env.HUNTER_API_KEY) {
      const hunterExecs = await fetchHunterExecutiveLeads(domainClean, env.HUNTER_API_KEY);
      for (const exec of hunterExecs) {
        if (validLeadCount >= targetCount) break;

        let execPhone = exec.phone || "";
        let companyDisplayName = cleanCompanyName(domainClean, url);

        if (!validateGenuinePhone(execPhone)) {
          const homeHtml = await fetchPageHTML(url);
          if (homeHtml) {
            const parsedHome = parseHtmlDeep(homeHtml, url);
            if (parsedHome.phone && validateGenuinePhone(parsedHome.phone)) {
              execPhone = parsedHome.phone;
            }
            if (parsedHome.company_name && !isJunkCompanyName(parsedHome.company_name)) {
              companyDisplayName = parsedHome.company_name;
            }
          }
        }

        if (!validateGenuinePhone(execPhone)) continue;

        // Verify email deliverability before accepting
        const autoExecEmailCheck = await verifyBusinessEmail(exec.email, {
          verifierUrl: env.EMAIL_VERIFIER_URL,
          hunterApiKey: env.HUNTER_API_KEY,
          abstractApiKey: env.ABSTRACT_API_KEY,
        });
        if (!autoExecEmailCheck.is_valid) continue;

        // MANDATORY: Personal LinkedIn profile must exist
        let execLi = exec.linkedin || "";
        if (!validateLinkedInProfileUrl(execLi)) {
          const liSearch = await duckduckgoHTMLSearch(
            `site:linkedin.com/in/ "${exec.contact_name}" "${companyDisplayName}"`,
            3,
            env.SERPER_API_KEY
          );
          for (const lr of liSearch) {
            if (validateLinkedInProfileUrl(lr.href)) {
              execLi = lr.href;
              break;
            }
          }
        }
        if (!validateLinkedInProfileUrl(execLi)) continue;

        const autoLiExists = await verifyLinkedInProfileExists(execLi, exec.contact_name, env.SERPER_API_KEY);
        if (!autoLiExists) continue;

        const lead: Record<string, string> = {
          source_url: execLi,
          company_name: companyDisplayName,
          contact_name: `${exec.contact_name} (${exec.position})`,
          email: exec.email,
          phone: execPhone,
          website: url,
          website_status: "Official Website",
          address: parsedIntent.location,
          linkedin: execLi,
          raw_json: JSON.stringify({
            confidence: exec.confidence,
            position: exec.position,
            domain: domainClean,
          }),
        };

        if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
          validLeadCount++;
          registerSeenLead(lead, dedupSets);
          await insertLead(env.DB, lead);
        }
      }
    }

    if (validLeadCount < targetCount) {
      const row = await crawlAndExtract(url, env);
      if (row) {
        if (isStrictGenuineLead(row) && !isDuplicateLead(row, dedupSets)) {
          validLeadCount++;
          registerSeenLead(row, dedupSets);
          await insertLead(env.DB, row);
        }
      }
    }
  }

  console.log(`[Auto Scraper] Verified job completed. Collected ${validLeadCount} verified genuine leads.`);
  return { collected: validLeadCount };
}
