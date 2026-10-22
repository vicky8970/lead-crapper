// ─── D1 Database Operations ──────────────────────────────────────────────────
// All Cloudflare D1 database interactions for leads, deduplication, and exports

import type { Env } from "../env.d";
import type { Lead } from "./types";
import { FIELDNAMES } from "./types";
import { extractDomain, isJunkCompanyName } from "./utils";

// ─── 4-Tier Deduplication Engine ────────────────────────────────────────────

export interface DedupSets {
  emails: Set<string>;
  domains: Set<string>;
  phones: Set<string>;
  companies: Set<string>;
}

/**
 * Load existing leads from D1 into memory Set objects for 4-tier deduplication.
 * This replaces the Python CSV-based dedup set loading.
 */
export async function loadDedupSets(db?: D1Database): Promise<DedupSets> {
  const sets: DedupSets = {
    emails: new Set(),
    domains: new Set(),
    phones: new Set(),
    companies: new Set(),
  };

  if (!db || typeof db.prepare !== "function") {
    return sets;
  }

  try {
    const rows = await db
      .prepare("SELECT email, website, phone, company_name FROM leads")
      .all<{ email: string; website: string; phone: string; company_name: string }>();

    if (rows.results) {
      for (const row of rows.results) {
        const email = (row.email || "").toLowerCase().trim();
        const website = (row.website || "").toLowerCase().trim();
        const phone = (row.phone || "").trim();
        const company = (row.company_name || "").toLowerCase().trim();

        if (email) sets.emails.add(email);
        if (website) {
          const dom = extractDomain(website);
          if (dom) sets.domains.add(dom);
        }
        if (phone) {
          const cleanPh = phone.replace(/\D/g, "");
          if (cleanPh.length >= 7) sets.phones.add(cleanPh);
        }
        if (company && company.length >= 3 && !isJunkCompanyName(company)) {
          sets.companies.add(company);
        }
      }
    }
  } catch (e) {
    console.error("[Dedup Load Error]", e);
  }

  return sets;
}

/**
 * Check if a lead is a duplicate against the 4-tier dedup sets.
 */
export function isDuplicateLead(
  row: Record<string, string>,
  sets: DedupSets
): boolean {
  const email = (row.email || "").toLowerCase().trim();
  const website = (row.website || "").toLowerCase().trim();
  const phone = (row.phone || "").trim();
  const company = (row.company_name || "").toLowerCase().trim();

  // 1. Email deduplication (primary unique key)
  if (email && sets.emails.has(email)) return true;

  // 2. Phone deduplication
  if (phone) {
    const cleanPh = phone.replace(/\D/g, "");
    if (cleanPh.length >= 7 && sets.phones.has(cleanPh)) return true;
  }

  // 3. For leads without email, deduplicate by company domain or company name
  if (!email) {
    if (website) {
      const dom = extractDomain(website);
      if (dom && sets.domains.has(dom)) return true;
    }
    if (company && company.length >= 3 && sets.companies.has(company) && !isJunkCompanyName(company)) {
      return true;
    }
  }

  return false;
}

/**
 * Register a new lead into the dedup sets (call after saving to D1).
 */
export function registerSeenLead(
  row: Record<string, string>,
  sets: DedupSets
): void {
  const email = (row.email || "").toLowerCase().trim();
  const website = (row.website || "").toLowerCase().trim();
  const phone = (row.phone || "").trim();
  const company = (row.company_name || "").toLowerCase().trim();

  if (email) sets.emails.add(email);
  if (website) {
    const dom = extractDomain(website);
    if (dom) sets.domains.add(dom);
  }
  if (phone) {
    const cleanPh = phone.replace(/\D/g, "");
    if (cleanPh.length >= 7) sets.phones.add(cleanPh);
  }
  if (company && company.length >= 3 && !isJunkCompanyName(company)) {
    sets.companies.add(company);
  }
}

// ─── Lead CRUD Operations ───────────────────────────────────────────────────

/**
 * Insert a new lead into the D1 database.
 */
export async function insertLead(db?: D1Database, lead?: Record<string, string>): Promise<void> {
  try {
    if (!lead || !db || typeof db.prepare !== "function") return;
    const emailVal = (lead.email || "").trim() || null;
    const websiteVal = (lead.website || "").trim() || null;
    const sourceUrlVal = (lead.source_url || "").trim() || null;
    const companyNameVal = (lead.company_name || "").trim();

    if (!companyNameVal) return;

    const res = await db
      .prepare(
        `INSERT OR REPLACE INTO leads 
        (source_url, company_name, contact_name, email, phone, website, address, linkedin, twitter, instagram, facebook, raw_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        sourceUrlVal,
        companyNameVal,
        lead.contact_name || "",
        emailVal,
        lead.phone || "",
        websiteVal,
        lead.address || "",
        lead.linkedin || "",
        lead.twitter || "",
        lead.instagram || "",
        lead.facebook || "",
        lead.raw_json || ""
      )
      .run();

    console.log(`[D1 Success] Saved lead to D1: ${companyNameVal} (${emailVal})`, JSON.stringify(res));
  } catch (e) {
    console.error(`[D1 Insert Lead Error] Failed for ${lead?.company_name || "unknown"}:`, e);
    throw e;
  }
}

/**
 * Get all leads from D1.
 */
export async function getAllLeads(db: D1Database): Promise<Lead[]> {
  try {
    const result = await db
      .prepare("SELECT * FROM leads ORDER BY created_at DESC")
      .all<Lead>();
    return result.results || [];
  } catch (e) {
    console.error("[D1 Get All Leads Error]", e);
    return [];
  }
}

/**
 * Search leads with optional text filter.
 */
export async function searchLeads(
  db: D1Database,
  query?: string,
  limit = 500
): Promise<Lead[]> {
  try {
    if (query && query.trim()) {
      const searchTerm = `%${query.trim()}%`;
      const result = await db
        .prepare(
          `SELECT * FROM leads 
           WHERE company_name LIKE ? OR email LIKE ? OR phone LIKE ? OR website LIKE ? OR address LIKE ?
           ORDER BY created_at DESC LIMIT ?`
        )
        .bind(searchTerm, searchTerm, searchTerm, searchTerm, searchTerm, limit)
        .all<Lead>();
      return result.results || [];
    }
    const result = await db
      .prepare("SELECT * FROM leads ORDER BY created_at DESC LIMIT ?")
      .bind(limit)
      .all<Lead>();
    return result.results || [];
  } catch (e) {
    console.error("[D1 Search Leads Error]", e);
    return [];
  }
}

/**
 * Get lead count metrics.
 */
export async function getLeadMetrics(db: D1Database): Promise<{
  total: number;
  with_email: number;
  with_phone: number;
}> {
  try {
    const total = await db.prepare("SELECT COUNT(*) as cnt FROM leads").first<{ cnt: number }>();
    const withEmail = await db
      .prepare("SELECT COUNT(*) as cnt FROM leads WHERE email IS NOT NULL AND email != ''")
      .first<{ cnt: number }>();
    const withPhone = await db
      .prepare("SELECT COUNT(*) as cnt FROM leads WHERE phone IS NOT NULL AND phone != ''")
      .first<{ cnt: number }>();

    return {
      total: total?.cnt || 0,
      with_email: withEmail?.cnt || 0,
      with_phone: withPhone?.cnt || 0,
    };
  } catch {
    return { total: 0, with_email: 0, with_phone: 0 };
  }
}

/**
 * Clear all leads (with confirmation).
 */
export async function clearAllLeads(db: D1Database): Promise<{ removed: string[]; failed: string[] }> {
  const removed: string[] = [];
  const failed: string[] = [];
  try {
    await db.prepare("DELETE FROM leads").run();
    removed.push("leads");
  } catch {
    failed.push("leads");
  }
  return { removed, failed };
}

// ─── CSV Export from D1 ─────────────────────────────────────────────────────

/**
 * Generate a CSV string from all leads in D1.
 */
export async function generateLeadsCSV(db: D1Database): Promise<string> {
  const leads = await getAllLeads(db);
  const header = FIELDNAMES.join(",");
  const rows = leads.map((lead) =>
    FIELDNAMES.map((field) => {
      let val = String((lead as any)[field] || "");
      // Prevent CSV Formula Injection
      if (/^[=+\-@\t\r]/.test(val)) {
        val = "'" + val;
      }
      val = val.replace(/"/g, '""');
      return `"${val}"`;
    }).join(",")
  );
  return [header, ...rows].join("\n");
}

// ─── Consultation Operations ───────────────────────────────────────────────

/**
 * Save a consultation form submission into D1 database.
 * Maps client name and WhatsApp number into both consultations and leads tables.
 */
export async function saveConsultation(
  db: D1Database,
  name: string,
  whatsapp: string
): Promise<{ id?: number; success: boolean }> {
  try {
    const cleanName = name.trim();
    const cleanPhone = whatsapp.trim();
    const rawJson = JSON.stringify({
      name: cleanName,
      whatsapp: cleanPhone,
      source: "Book Free Consultation Form",
      channel: "WhatsApp",
      created_at: new Date().toISOString(),
    });

    // 1. Insert into consultations table
    const consultRes = await db
      .prepare(
        "INSERT INTO consultations (name, whatsapp, status, notes) VALUES (?, ?, 'pending', ?)"
      )
      .bind(cleanName, cleanPhone, "Booked via Email/Web Template")
      .run();

    // 2. Also map into leads table so it displays in the main dashboard table
    const companyTitle = `${cleanName} (Consultation Booking)`;
    await db
      .prepare(
        `INSERT INTO leads (
          source_url, company_name, contact_name, phone, website_status, score, source_prompt, raw_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        "Consultation Form",
        companyTitle,
        cleanName,
        cleanPhone,
        "Consultation Prospect",
        100,
        "Direct Booking via email_template.html",
        rawJson
      )
      .run();

    return { success: true, id: consultRes.meta?.last_row_id };
  } catch (err) {
    console.error("[D1 Save Consultation Error]", err);
    throw err;
  }
}
