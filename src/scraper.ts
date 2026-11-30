// ─── Scraper Engine ──────────────────────────────────────────────────────────
// Full lead scraping pipeline: search → crawl → extract → validate → save
// Uses Cloudflare Browser Rendering API for JS-heavy pages and fetch+Cheerio for static pages

import type { Env } from "../env.d";
import type { Lead, SSEEvent } from "./types";
import { EXCLUDE_DOMAINS, isExcludedDomain } from "./types";
import {
  extractDomain,
  isStrictGenuineLead,
  isValidIndiaDirectoryLead,
  isFakeOrGenericContactName,
  cleanCompanyName,
  isJunkCompanyName,
  verifyOfficialWebsite,
  validateGenuineEmail,
  validateGenuinePhone,
  validateLinkedInProfileUrl,
  verifyLinkedInProfileExists,
  checkMxRecords,
} from "./utils";
import {
  verifyBusinessEmail,
  cleanAndSanitizeEmail,
  isRoleOrDepartmentInbox,
  isStrictPersonalEmail,
  fetchHunterExecutiveLeads,
  findExecutiveEmailWithHunter,
} from "./verifier";
import { loadDedupSets, isDuplicateLead, registerSeenLead, insertLead } from "./db";
import type { DedupSets } from "./db";
import { parseHtmlDeep, findContactPageUrls } from "./parser";
import { interpretLeadPrompt, discoverSearchTargets, discoverLeadsWithGemini, discoverLinkedInExecutivesViaSerper, isSerperExhausted, duckduckgoHTMLSearch, parseLinkedInTitle, scrapeJustDialLeads } from "./search";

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

  // Step 5: Resolve genuine executive contact person and LinkedIn profile
  let executiveContact = data.contact_name || "";
  let linkedinUrl = data.social_media_links.linkedin || "";

  if ((!executiveContact || isFakeOrGenericContactName(executiveContact, compName) || !validateLinkedInProfileUrl(linkedinUrl)) && env.SERPER_API_KEY) {
    const liQuery = executiveContact && !isFakeOrGenericContactName(executiveContact, compName)
      ? `site:linkedin.com/in/ "${executiveContact}" "${compName}"`
      : `site:linkedin.com/in/ "${compName}" ("CEO" OR "Founder" OR "Owner" OR "President")`;
    const liResults = await duckduckgoHTMLSearch(liQuery, 3, env.SERPER_API_KEY);
    for (const lr of liResults) {
      if (validateLinkedInProfileUrl(lr.href)) {
        linkedinUrl = lr.href;
        const parsed = parseLinkedInTitle(lr.title);
        if (parsed.name && (!executiveContact || isFakeOrGenericContactName(executiveContact, compName))) {
          executiveContact = `${parsed.name} (${parsed.role || "Executive"})`;
        }
        break;
      }
    }
  }

  // Strictly require a genuine human decision-maker contact name (drops anonymous pages or "FotMob Owner/Executive")
  if (!executiveContact || isFakeOrGenericContactName(executiveContact, compName)) {
    return null;
  }

  // Step 6: Verify email — strictly drop generic role-based / department inboxes (sales@, hello@, info@, etc.)
  let leadEmail = cleanAndSanitizeEmail(data.email);

  // If website email is missing or is a role email, try finding direct executive email via Hunter
  if ((!leadEmail || isRoleOrDepartmentInbox(leadEmail.split("@")[0], extractDomain(leadEmail))) && env.HUNTER_API_KEY) {
    const rawPerson = executiveContact.replace(/\s*\(.*?\)/, "").trim();
    const hunterResult = await findExecutiveEmailWithHunter(compName, extractDomain(url), rawPerson, env.HUNTER_API_KEY);
    if (hunterResult && hunterResult.email) {
      leadEmail = cleanAndSanitizeEmail(hunterResult.email);
    }
  }

  if (!leadEmail) return null;

  const emailVerification = await verifyBusinessEmail(leadEmail, {
    verifierUrl: env.EMAIL_VERIFIER_URL,
    hunterApiKey: env.HUNTER_API_KEY,
    abstractApiKey: env.ABSTRACT_API_KEY,
    skipSmtpCheck: true,
  });

  if (!emailVerification.is_valid) {
    console.log(`[Verifier] Dropping low-quality, role-based or fake email from ${url}: ${leadEmail} (${emailVerification.reason})`);
    return null;
  }
  leadEmail = emailVerification.clean_email;

  // Step 7: Verify phone if available
  let leadPhone = data.phone || "";
  if (leadPhone && !validateGenuinePhone(leadPhone)) {
    leadPhone = "";
  }

  const webInfo = verifyOfficialWebsite(url);

  return {
    source_url: linkedinUrl || url,
    company_name: compName,
    contact_name: executiveContact,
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

      // ─── Channel 0: LinkedIn Executive Discovery via Serper + Hunter.io ─────
      // Highest quality channel: finds REAL LinkedIn profiles of decision-makers,
      // then resolves their verified business emails via Hunter.io Email Finder.
      // Produces genuinely verified CEO/Owner emails with independently confirmed identity.
      {
        const liQueries = parsedIntent.synthesized_queries.filter((q) =>
          q.toLowerCase().includes("linkedin.com")
        );

        if (liQueries.length > 0 && env.SERPER_API_KEY && !isSerperExhausted() && subrequestsUsed < MAX_SUBREQUESTS - 15) {
          subrequestsUsed += 3;
          yield {
            type: "log",
            message: `[LinkedIn Discovery] Searching LinkedIn for real ${niche} decision-makers in ${location}...`,
          };

          try {
            const linkedInExecs = await discoverLinkedInExecutivesViaSerper(
              liQueries.slice(0, 5),
              location,
              env.SERPER_API_KEY,
              env.HUNTER_API_KEY,
              Math.min(15, targetCount - validLeadCount)
            );

            if (linkedInExecs.length > 0) {
              yield {
                type: "log",
                message: `[LinkedIn Discovery] Found ${linkedInExecs.length} executive profiles. Verifying emails...`,
              };

              for (const exec of linkedInExecs) {
                if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

                const leadEmail = exec.email || "";
                if (!leadEmail) continue;

                subrequestsUsed++;
                const emailVerification = await verifyBusinessEmail(leadEmail, {
                  skipSmtpCheck: true,
                  hunterApiKey: env.HUNTER_API_KEY,
                  abstractApiKey: env.ABSTRACT_API_KEY,
                });

                if (!emailVerification.is_valid) continue;

                const contactPerson = (exec.contact_name || "").trim();
                if (!contactPerson || isFakeOrGenericContactName(contactPerson, exec.company_name)) continue;

                const webInfo = verifyOfficialWebsite(exec.website);

                const lead: Record<string, string> = {
                  source_url: exec.linkedin || exec.website || "",
                  company_name: exec.company_name,
                  contact_name: contactPerson,
                  email: emailVerification.clean_email,
                  phone: exec.phone || "",
                  website: webInfo.clean_url,
                  website_status: webInfo.status,
                  address: exec.address || location,
                  linkedin: exec.linkedin,
                  twitter: "",
                  instagram: "",
                  facebook: "",
                  raw_json: JSON.stringify(exec),
                };

                if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
                  validLeadCount++;
                  registerSeenLead(lead, dedupSets);
                  await insertLead(env.DB, lead);

                  yield {
                    type: "log",
                    message: `[LinkedIn Executive ✓] ${lead.company_name} | ${lead.contact_name} | ${lead.email}`,
                  };
                  yield { type: "lead", data: lead as any, valid_count: validLeadCount };
                }
              }
            }
          } catch (liErr) {
            console.warn(`[LinkedIn Discovery Error] ${liErr}`);
          }
        }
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
          Math.min(15, targetCount - validLeadCount),
          expansionRound
        );

        for (const g of geminiLeads) {
          if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

          try {
            const webUrl = (g.website || "").trim();
            const company = (g.company_name || cleanCompanyName("", webUrl)).trim();
            let verifiedEmail = "";
            let verifiedPhone = (g.phone || "").trim();
            let contactPerson = (g.contact_name || "").trim();

            if (!company || isJunkCompanyName(company)) continue;
            if (isFakeOrGenericContactName(contactPerson, company)) {
              contactPerson = `${company} Owner/CEO`;
            }

            const targetDomain = extractDomain(webUrl);

            // Step A: If the company has a real website, crawl it to extract the REAL published email
            if (webUrl && targetDomain && !isExcludedDomain(targetDomain) && subrequestsUsed < MAX_SUBREQUESTS - 3) {
              subrequestsUsed++;
              const crawledData = await crawlAndExtract(webUrl, env, false);
              if (crawledData && crawledData.email) {
                verifiedEmail = cleanAndSanitizeEmail(crawledData.email);
                if (crawledData.phone && !verifiedPhone) verifiedPhone = crawledData.phone;
                if (crawledData.contact_name && !isFakeOrGenericContactName(crawledData.contact_name, company)) {
                  contactPerson = crawledData.contact_name;
                }
              }
            }

            // Step B: If website crawl didn't find an email, check Hunter.io using real domain
            if (!verifiedEmail && targetDomain && env.HUNTER_API_KEY && subrequestsUsed < MAX_SUBREQUESTS - 3) {
              subrequestsUsed++;
              const rawName = contactPerson.replace(/\s*\(.*?\)/, "").trim();
              const hunterRes = await findExecutiveEmailWithHunter(company, targetDomain, rawName, env.HUNTER_API_KEY);
              if (hunterRes?.email) {
                verifiedEmail = cleanAndSanitizeEmail(hunterRes.email);
              }
            }

            // Step C: If Gemini provided a candidate email, ONLY accept it if its domain matches the company's real domain
            // AND passes strict personal email check AND has active MX records
            if (!verifiedEmail && g.email) {
              const candidateEmail = cleanAndSanitizeEmail(g.email);
              const candidateDomain = extractDomain(candidateEmail);

              const isMatchingDomain = targetDomain && (candidateDomain === targetDomain || candidateDomain.endsWith("." + targetDomain));

              if (isMatchingDomain && isStrictPersonalEmail(candidateEmail)) {
                const mxOk = await checkMxRecords(candidateEmail);
                if (mxOk) {
                  verifiedEmail = candidateEmail;
                }
              }
            }

            // Verify the email if one was resolved
            if (verifiedEmail) {
              const emailVerification = await verifyBusinessEmail(verifiedEmail, {
                skipSmtpCheck: true,
              });
              if (!emailVerification.is_valid) {
                verifiedEmail = "";
              } else {
                verifiedEmail = emailVerification.clean_email;
              }
            }

            const webInfo = verifyOfficialWebsite(webUrl);
            let liUrl = g.linkedin || "";
            if (liUrl && !validateLinkedInProfileUrl(liUrl)) {
              liUrl = "";
            }

            const hasValidPhone = validateGenuinePhone(verifiedPhone);
            const hasValidEmail = Boolean(verifiedEmail && validateGenuineEmail(verifiedEmail));

            // NEVER save a lead with fake/hallucinated data: must have either verified email or valid direct phone
            if (!hasValidEmail && !hasValidPhone) continue;

            const lead: Record<string, string> = {
              source_url: liUrl || webUrl || `https://${targetDomain || "lead.local"}`,
              company_name: company,
              contact_name: contactPerson,
              email: verifiedEmail,
              phone: hasValidPhone ? verifiedPhone : "",
              website: webInfo.clean_url,
              website_status: webInfo.status,
              address: g.address || location,
              linkedin: liUrl,
              twitter: "",
              instagram: "",
              facebook: "",
              raw_json: JSON.stringify(g),
            };

            const isAcceptable = isStrictGenuineLead(lead) || (hasValidPhone && isValidIndiaDirectoryLead(lead));

            if (isAcceptable && !isDuplicateLead(lead, dedupSets)) {
              validLeadCount++;
              registerSeenLead(lead, dedupSets);
              await insertLead(env.DB, lead);

              yield {
                type: "log",
                message: `[Verified Decision Maker ✓] ${lead.company_name} | ${lead.contact_name} | ${lead.email || "Phone Only: " + lead.phone}`,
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

            let contactPerson = (item.contactName || "").trim();
            if ((!contactPerson || isFakeOrGenericContactName(contactPerson, item.cleanName)) && env.SERPER_API_KEY && subrequestsUsed < MAX_SUBREQUESTS - 3) {
              subrequestsUsed++;
              const liQuery = `site:linkedin.com/in/ "${item.cleanName}" ("CEO" OR "Founder" OR "Owner")`;
              const liRes = await duckduckgoHTMLSearch(liQuery, 2, env.SERPER_API_KEY);
              for (const lr of liRes) {
                if (validateLinkedInProfileUrl(lr.href)) {
                  linkedinUrl = lr.href;
                  const parsed = parseLinkedInTitle(lr.title);
                  if (parsed.name) {
                    contactPerson = `${parsed.name} (${parsed.role || "Owner/CEO"})`;
                    break;
                  }
                }
              }
            }

            if (!contactPerson || isFakeOrGenericContactName(contactPerson, item.cleanName)) {
              continue; // Strictly drop if no real human decision-maker identified
            }

            const rawPhone = item.phones[0] || "";
            const hasValidPhone = validateGenuinePhone(rawPhone);

            const lead: Record<string, string> = {
              source_url: linkedinUrl || item.searchResult.href,
              company_name: item.cleanName,
              contact_name: contactPerson,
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

      // ─── Channel 4: India JustDial & Directory SMB Discovery ────────────────
      const isIndiaQuery =
        parsedIntent.justdial_intent ||
        location.toLowerCase().includes("india") ||
        ["delhi", "mumbai", "gurgaon", "noida", "bangalore", "bengaluru", "pune", "hyderabad", "chennai", "jaipur", "ahmedabad", "kolkata", "surat", "lucknow", "chandigarh", "indore"].some(
          (c) => location.toLowerCase().includes(c) || prompt.toLowerCase().includes(c)
        );

      if (isIndiaQuery && validLeadCount < targetCount && subrequestsUsed < MAX_SUBREQUESTS - 5) {
        subrequestsUsed += 2;
        yield {
          type: "log",
          message: `[JustDial 🇮🇳] Searching JustDial & Indian SMB directories for "${niche}" in ${location}...`,
        };

        try {
          const jdLeads = await scrapeJustDialLeads(
            niche,
            location,
            env.SERPER_API_KEY,
            env.HUNTER_API_KEY,
            Math.min(10, targetCount - validLeadCount)
          );

          for (const jd of jdLeads) {
            if (validLeadCount >= targetCount || subrequestsUsed >= MAX_SUBREQUESTS) break;

            let leadEmail = jd.email || "";
            if (leadEmail) {
              subrequestsUsed++;
              const emailVerification = await verifyBusinessEmail(leadEmail, {
                skipSmtpCheck: true,
                hunterApiKey: env.HUNTER_API_KEY,
                abstractApiKey: env.ABSTRACT_API_KEY,
              });
              if (!emailVerification.is_valid) {
                leadEmail = "";
              } else {
                leadEmail = emailVerification.clean_email;
              }
            }

            const webInfo = verifyOfficialWebsite(jd.website);

            const lead: Record<string, string> = {
              source_url: jd.source_url || "https://www.justdial.com",
              company_name: jd.company_name,
              contact_name: jd.contact_name,
              email: leadEmail,
              phone: jd.phone,
              website: webInfo.clean_url,
              website_status: webInfo.clean_url ? webInfo.status : "No Website (Web Dev Prospect)",
              address: jd.address || `${location}, India`,
              linkedin: "",
              twitter: "",
              instagram: "",
              facebook: "",
              raw_json: JSON.stringify(jd),
            };

            if ((isStrictGenuineLead(lead) || isValidIndiaDirectoryLead(lead)) && !isDuplicateLead(lead, dedupSets)) {
              validLeadCount++;
              registerSeenLead(lead, dedupSets);
              await insertLead(env.DB, lead);

              yield {
                type: "log",
                message: `[JustDial 🇮🇳 Lead] ${lead.company_name} | ${lead.contact_name} | ${lead.email || "Phone: " + lead.phone} | ${lead.website_status}`,
              };
              yield { type: "lead", data: lead as any, valid_count: validLeadCount };
            }
          }
        } catch (jdErr) {
          console.warn(`[JustDial Discovery Notice] ${jdErr}`);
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

  // Channel 0: LinkedIn Executive Discovery via Serper + Hunter.io
  if (env.SERPER_API_KEY && !isSerperExhausted()) {
    try {
      const liQueries = parsedIntent.synthesized_queries.filter((q) =>
        q.toLowerCase().includes("linkedin.com")
      );
      if (liQueries.length > 0) {
        const linkedInExecs = await discoverLinkedInExecutivesViaSerper(
          liQueries.slice(0, 5),
          location,
          env.SERPER_API_KEY,
          env.HUNTER_API_KEY,
          Math.min(15, targetCount)
        );

        for (const exec of linkedInExecs) {
          if (validLeadCount >= targetCount) break;
          if (!exec.email) continue;

          const emailVerification = await verifyBusinessEmail(exec.email, {
            skipSmtpCheck: true,
            hunterApiKey: env.HUNTER_API_KEY,
            abstractApiKey: env.ABSTRACT_API_KEY,
          });
          if (!emailVerification.is_valid) continue;

          const contactPerson = (exec.contact_name || "").trim();
          if (!contactPerson || isFakeOrGenericContactName(contactPerson, exec.company_name)) continue;

          const webInfo = verifyOfficialWebsite(exec.website);
          const lead: Record<string, string> = {
            source_url: exec.linkedin || exec.website || "",
            company_name: exec.company_name,
            contact_name: contactPerson,
            email: emailVerification.clean_email,
            phone: exec.phone || "",
            website: webInfo.clean_url,
            website_status: webInfo.status,
            address: exec.address || location,
            linkedin: exec.linkedin,
            raw_json: JSON.stringify(exec),
          };

          if (isStrictGenuineLead(lead) && !isDuplicateLead(lead, dedupSets)) {
            validLeadCount++;
            registerSeenLead(lead, dedupSets);
            await insertLead(env.DB, lead);
          }
        }
      }
    } catch (e) {
      console.warn(`[Auto Scraper LinkedIn Discovery] ${e}`);
    }
  }

  // Channel 1: Gemini Grounded SMB Discovery
  if (env.GEMINI_API_KEY) {
    try {
      const geminiLeads = await discoverLeadsWithGemini(
        niche,
        location,
        env.GEMINI_API_KEY,
        Math.min(20, targetCount),
        0
      );

      for (const g of geminiLeads) {
        if (validLeadCount >= targetCount) break;

        try {
          const webUrl = (g.website || "").trim();
          const company = (g.company_name || cleanCompanyName("", webUrl)).trim();
          let verifiedEmail = "";
          let verifiedPhone = (g.phone || "").trim();
          let contactPerson = (g.contact_name || "").trim();

          if (!company || isJunkCompanyName(company)) continue;
          if (isFakeOrGenericContactName(contactPerson, company)) {
            contactPerson = `${company} Owner/CEO`;
          }

          const targetDomain = extractDomain(webUrl);

          // Step A: If the company has a real website, crawl it to extract the REAL published email
          if (webUrl && targetDomain && !isExcludedDomain(targetDomain)) {
            const crawledData = await crawlAndExtract(webUrl, env, false);
            if (crawledData && crawledData.email) {
              verifiedEmail = cleanAndSanitizeEmail(crawledData.email);
              if (crawledData.phone && !verifiedPhone) verifiedPhone = crawledData.phone;
              if (crawledData.contact_name && !isFakeOrGenericContactName(crawledData.contact_name, company)) {
                contactPerson = crawledData.contact_name;
              }
            }
          }

          // Step B: If website crawl didn't find an email, check Hunter.io using real domain
          if (!verifiedEmail && targetDomain && env.HUNTER_API_KEY) {
            const rawName = contactPerson.replace(/\s*\(.*?\)/, "").trim();
            const hunterRes = await findExecutiveEmailWithHunter(company, targetDomain, rawName, env.HUNTER_API_KEY);
            if (hunterRes?.email) {
              verifiedEmail = cleanAndSanitizeEmail(hunterRes.email);
            }
          }

          // Step C: If Gemini provided a candidate email, ONLY accept it if its domain matches the company's real domain
          // AND passes strict personal email check AND has active MX records
          if (!verifiedEmail && g.email) {
            const candidateEmail = cleanAndSanitizeEmail(g.email);
            const candidateDomain = extractDomain(candidateEmail);

            const isMatchingDomain = targetDomain && (candidateDomain === targetDomain || candidateDomain.endsWith("." + targetDomain));

            if (isMatchingDomain && isStrictPersonalEmail(candidateEmail)) {
              const mxOk = await checkMxRecords(candidateEmail);
              if (mxOk) {
                verifiedEmail = candidateEmail;
              }
            }
          }

          // Verify the email if one was resolved
          if (verifiedEmail) {
            const emailVerification = await verifyBusinessEmail(verifiedEmail, {
              skipSmtpCheck: true,
            });
            if (!emailVerification.is_valid) {
              verifiedEmail = "";
            } else {
              verifiedEmail = emailVerification.clean_email;
            }
          }

          const webInfo = verifyOfficialWebsite(webUrl);
          let liUrl = g.linkedin || "";
          if (liUrl && !validateLinkedInProfileUrl(liUrl)) liUrl = "";

          const hasValidPhone = validateGenuinePhone(verifiedPhone);
          const hasValidEmail = Boolean(verifiedEmail && validateGenuineEmail(verifiedEmail));

          if (!hasValidEmail && !hasValidPhone) continue;

          const lead: Record<string, string> = {
            source_url: liUrl || webUrl || `https://${targetDomain || "lead.local"}`,
            company_name: company,
            contact_name: contactPerson,
            email: verifiedEmail,
            phone: hasValidPhone ? verifiedPhone : "",
            website: webInfo.clean_url,
            website_status: webInfo.status,
            address: g.address || location,
            linkedin: liUrl,
            raw_json: JSON.stringify(g),
          };

          const isAcceptable = isStrictGenuineLead(lead) || (hasValidPhone && isValidIndiaDirectoryLead(lead));

          if (isAcceptable && !isDuplicateLead(lead, dedupSets)) {
            validLeadCount++;
            registerSeenLead(lead, dedupSets);
            await insertLead(env.DB, lead);
          }
        } catch (leadErr) {
          console.warn(`[Auto Scraper Lead Warning] ${leadErr}`);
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

  // Channel 3: JustDial & Indian Directories for Indian/JustDial queries
  const isIndiaAuto =
    parsedIntent.justdial_intent ||
    location.toLowerCase().includes("india") ||
    ["delhi", "mumbai", "gurgaon", "noida", "bangalore", "bengaluru", "pune", "hyderabad", "chennai", "jaipur", "ahmedabad", "kolkata", "surat", "lucknow", "chandigarh", "indore"].some(
      (c) => location.toLowerCase().includes(c) || prompt.toLowerCase().includes(c)
    );

  if (isIndiaAuto && validLeadCount < targetCount) {
    try {
      const jdLeads = await scrapeJustDialLeads(
        niche,
        location,
        env.SERPER_API_KEY,
        env.HUNTER_API_KEY,
        Math.min(15, targetCount - validLeadCount)
      );

      for (const jd of jdLeads) {
        if (validLeadCount >= targetCount) break;

        let leadEmail = jd.email || "";
        if (leadEmail) {
          const emailVerification = await verifyBusinessEmail(leadEmail, {
            skipSmtpCheck: true,
            hunterApiKey: env.HUNTER_API_KEY,
            abstractApiKey: env.ABSTRACT_API_KEY,
          });
          if (!emailVerification.is_valid) {
            leadEmail = "";
          } else {
            leadEmail = emailVerification.clean_email;
          }
        }

        const webInfo = verifyOfficialWebsite(jd.website);

        const lead: Record<string, string> = {
          source_url: jd.source_url || "https://www.justdial.com",
          company_name: jd.company_name,
          contact_name: jd.contact_name,
          email: leadEmail,
          phone: jd.phone,
          website: webInfo.clean_url,
          website_status: webInfo.clean_url ? webInfo.status : "No Website (Web Dev Prospect)",
          address: jd.address || `${location}, India`,
          linkedin: "",
          raw_json: JSON.stringify(jd),
        };

        if ((isStrictGenuineLead(lead) || isValidIndiaDirectoryLead(lead)) && !isDuplicateLead(lead, dedupSets)) {
          validLeadCount++;
          registerSeenLead(lead, dedupSets);
          await insertLead(env.DB, lead);
        }
      }
    } catch (e) {
      console.warn(`[Auto Scraper JustDial Warning] ${e}`);
    }
  }

  console.log(`[Auto Scraper] Verified job completed. Collected ${validLeadCount} verified genuine leads.`);
  return { collected: validLeadCount };
}
