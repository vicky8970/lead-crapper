from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from typing import Any

from app.db.base import Database
from app.models.schemas import AppSettings
from app.services.utils import extract_domain, is_junk_company_name


# ── Dedup ────────────────────────────────────────────────────────────────────


class DedupSets:
    def __init__(self) -> None:
        self.emails: set[str] = set()
        self.domains: set[str] = set()
        self.phones: set[str] = set()
        self.companies: set[str] = set()


async def load_dedup_sets(db: Database) -> DedupSets:
    sets = DedupSets()
    rows = await db.fetch_all(
        "SELECT email, website, phone, company_name FROM leads"
    )
    for row in rows:
        email = (row.get("email") or "").lower().strip()
        website = (row.get("website") or "").lower().strip()
        phone = (row.get("phone") or "").strip()
        company = (row.get("company_name") or "").lower().strip()
        if email:
            sets.emails.add(email)
        if website:
            dom = extract_domain(website)
            if dom:
                sets.domains.add(dom)
        if phone:
            clean = "".join(c for c in phone if c.isdigit())
            if len(clean) >= 7:
                sets.phones.add(clean)
        if company and len(company) >= 3 and not is_junk_company_name(company):
            sets.companies.add(company)
    return sets


def is_duplicate_lead(row: dict[str, Any], sets: DedupSets) -> bool:
    email = (row.get("email") or "").lower().strip()
    website = (row.get("website") or "").lower().strip()
    phone = (row.get("phone") or "").strip()
    company = (row.get("company_name") or "").lower().strip()

    if email and email in sets.emails:
        return True
    if phone:
        clean = "".join(c for c in phone if c.isdigit())
        if len(clean) >= 7 and clean in sets.phones:
            return True
    if not email:
        if website:
            dom = extract_domain(website)
            if dom and dom in sets.domains:
                return True
        if (
            company
            and len(company) >= 3
            and company in sets.companies
            and not is_junk_company_name(company)
        ):
            return True
    return False


def register_seen_lead(row: dict[str, Any], sets: DedupSets) -> None:
    email = (row.get("email") or "").lower().strip()
    website = (row.get("website") or "").lower().strip()
    phone = (row.get("phone") or "").strip()
    company = (row.get("company_name") or "").lower().strip()
    if email:
        sets.emails.add(email)
    if website:
        dom = extract_domain(website)
        if dom:
            sets.domains.add(dom)
    if phone:
        clean = "".join(c for c in phone if c.isdigit())
        if len(clean) >= 7:
            sets.phones.add(clean)
    if company and len(company) >= 3 and not is_junk_company_name(company):
        sets.companies.add(company)


# ── Leads CRUD ───────────────────────────────────────────────────────────────


async def insert_lead(db: Database, lead: dict[str, Any]) -> int | None:
    company = (lead.get("company_name") or "").strip()
    if not company:
        return None

    email_val = (lead.get("email") or "").strip() or None
    website_val = (lead.get("website") or "").strip() or None
    domain = lead.get("domain") or (extract_domain(website_val or "") if website_val else "")
    need_tags = lead.get("need_tags") or ""
    if isinstance(need_tags, list):
        need_tags = ",".join(need_tags)

    raw = lead.get("raw_json") or ""
    if isinstance(raw, (dict, list)):
        raw = json.dumps(raw)

    result = await db.execute(
        """
        INSERT OR REPLACE INTO leads (
            source_url, company_name, contact_name, email, phone, website,
            website_status, domain, address, linkedin, twitter, instagram, facebook,
            score, need_score, need_tags, industry, company_size_band, location,
            email_confidence, verification_status, verified_at, source_prompt, raw_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (lead.get("source_url") or "").strip() or None,
            company,
            lead.get("contact_name") or "",
            email_val,
            lead.get("phone") or "",
            website_val,
            lead.get("website_status") or "",
            domain or "",
            lead.get("address") or "",
            lead.get("linkedin") or "",
            lead.get("twitter") or "",
            lead.get("instagram") or "",
            lead.get("facebook") or "",
            int(lead.get("score") or 0),
            int(lead.get("need_score") or 0),
            need_tags,
            lead.get("industry") or "",
            lead.get("company_size_band") or "",
            lead.get("location") or "",
            float(lead.get("email_confidence") or 0),
            lead.get("verification_status") or "unverified",
            lead.get("verified_at") or "",
            lead.get("source_prompt") or "",
            raw,
        ],
    )
    return result.get("last_row_id")


async def get_all_leads(db: Database) -> list[dict[str, Any]]:
    return await db.fetch_all("SELECT * FROM leads ORDER BY need_score DESC, created_at DESC")


async def search_leads(db: Database, query: str = "", limit: int = 500) -> list[dict[str, Any]]:
    if query.strip():
        term = f"%{query.strip()}%"
        return await db.fetch_all(
            """
            SELECT * FROM leads
            WHERE company_name LIKE ? OR email LIKE ? OR contact_name LIKE ?
               OR address LIKE ? OR website LIKE ? OR need_tags LIKE ?
            ORDER BY need_score DESC, created_at DESC
            LIMIT ?
            """,
            [term, term, term, term, term, term, limit],
        )
    return await db.fetch_all(
        "SELECT * FROM leads ORDER BY need_score DESC, created_at DESC LIMIT ?",
        [limit],
    )


async def get_lead_metrics(db: Database) -> dict[str, Any]:
    total = await db.fetch_one("SELECT COUNT(*) AS c FROM leads")
    with_email = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM leads WHERE email IS NOT NULL AND email != ''"
    )
    with_phone = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM leads WHERE phone IS NOT NULL AND phone != ''"
    )
    no_web = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE website IS NULL OR website = '' OR website_status LIKE '%No Website%'
        """
    )
    qualified = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM leads WHERE need_score >= 20"
    )
    return {
        "total_leads": (total or {}).get("c", 0),
        "with_email": (with_email or {}).get("c", 0),
        "with_phone": (with_phone or {}).get("c", 0),
        "no_website": (no_web or {}).get("c", 0),
        "qualified_leads": (qualified or {}).get("c", 0),
    }


async def clear_all_leads(db: Database) -> dict[str, Any]:
    camps = await db.execute("DELETE FROM email_campaigns")
    leads = await db.execute("DELETE FROM leads")
    return {
        "deleted_leads": leads.get("changes", 0),
        "deleted_campaigns": camps.get("changes", 0),
    }


async def generate_leads_csv(db: Database) -> str:
    leads = await get_all_leads(db)
    fields = [
        "id",
        "company_name",
        "contact_name",
        "email",
        "phone",
        "website",
        "website_status",
        "address",
        "need_score",
        "need_tags",
        "industry",
        "location",
        "email_confidence",
        "verification_status",
        "linkedin",
        "source_url",
        "created_at",
    ]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fields, extrasaction="ignore")
    writer.writeheader()
    for row in leads:
        writer.writerow({k: row.get(k, "") for k in fields})
    return buf.getvalue()


async def save_consultation(db: Database, name: str, whatsapp: str) -> dict[str, Any]:
    res = await db.execute(
        "INSERT INTO consultations (name, whatsapp) VALUES (?, ?)",
        [name, whatsapp],
    )
    await db.execute(
        """
        INSERT INTO leads (company_name, contact_name, phone, score, need_score, source_prompt, raw_json)
        VALUES (?, ?, ?, 100, 100, 'consultation', ?)
        """,
        [
            f"Consultation: {name}",
            name,
            whatsapp,
            json.dumps({"name": name, "whatsapp": whatsapp}),
        ],
    )
    return {"id": res.get("last_row_id")}


# ── Settings ─────────────────────────────────────────────────────────────────


DEFAULT_SETTINGS = AppSettings()


async def load_settings(db: Database) -> AppSettings:
    rows = await db.fetch_all("SELECT key, value FROM settings")
    data = {r["key"]: r["value"] for r in rows}
    return AppSettings(
        schedule_enabled=str(data.get("schedule_enabled", "true")).lower() == "true",
        schedule_time=data.get("schedule_time", DEFAULT_SETTINGS.schedule_time),
        cron_expression=data.get("cron_expression", DEFAULT_SETTINGS.cron_expression),
        schedule_query=data.get("schedule_query", DEFAULT_SETTINGS.schedule_query),
        daily_target=int(data.get("daily_target", DEFAULT_SETTINGS.daily_target)),
        auto_email_send=str(data.get("auto_email_send", "true")).lower() == "true",
        email_delay_seconds=int(
            data.get("email_delay_seconds", DEFAULT_SETTINGS.email_delay_seconds)
        ),
        last_run_key=data.get("last_run_key", ""),
        last_run_date=data.get("last_run_date", ""),
        smtp_email=data.get("sender_email", DEFAULT_SETTINGS.smtp_email),
        geo_priority=data.get("geo_priority", "global"),
    )


async def save_settings(db: Database, settings: AppSettings) -> None:
    mapping = {
        "schedule_enabled": str(settings.schedule_enabled).lower(),
        "schedule_time": settings.schedule_time,
        "cron_expression": settings.cron_expression,
        "schedule_query": settings.schedule_query,
        "daily_target": str(settings.daily_target),
        "auto_email_send": str(settings.auto_email_send).lower(),
        "email_delay_seconds": str(settings.email_delay_seconds),
        "last_run_key": settings.last_run_key,
        "last_run_date": settings.last_run_date,
        "sender_email": settings.smtp_email,
        "geo_priority": settings.geo_priority,
    }
    for key, value in mapping.items():
        await db.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
            [key, value],
        )


# ── Campaigns / suppression ──────────────────────────────────────────────────


async def get_campaigns(db: Database, limit: int = 100) -> list[dict[str, Any]]:
    return await db.fetch_all(
        "SELECT * FROM email_campaigns ORDER BY sent_at DESC LIMIT ?",
        [limit],
    )


async def get_new_replies(db: Database) -> list[dict[str, Any]]:
    rows = await db.fetch_all(
        "SELECT * FROM email_replies WHERE notified = 0 ORDER BY received_at DESC"
    )
    return rows


async def is_suppressed(db: Database, email: str) -> bool:
    row = await db.fetch_one(
        "SELECT id FROM suppression_list WHERE email = ?",
        [email.lower().strip()],
    )
    return row is not None


async def add_suppression(db: Database, email: str, reason: str = "unsubscribe") -> None:
    await db.execute(
        "INSERT OR IGNORE INTO suppression_list (email, reason) VALUES (?, ?)",
        [email.lower().strip(), reason],
    )


RESEND_QUEUE_BATCH_DEFAULT = 90
RESEND_DAILY_CAP = 90


def _utc_today_prefix() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


async def count_resend_sent_today(db: Database) -> int:
    day = _utc_today_prefix()
    row = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE resend_sent_at IS NOT NULL AND resend_sent_at != ''
          AND substr(resend_sent_at, 1, 10) = ?
        """,
        [day],
    )
    return int((row or {}).get("c", 0) or 0)


async def count_resend_stats(db: Database) -> dict[str, int]:
    queued = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE resend_queued_at IS NOT NULL AND resend_queued_at != ''
          AND (resend_sent_at IS NULL OR resend_sent_at = '')
          AND email IS NOT NULL AND email != ''
        """
    )
    sent = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE resend_sent_at IS NOT NULL AND resend_sent_at != ''
        """
    )
    eligible = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads l
        WHERE l.email IS NOT NULL AND l.email != ''
          AND (l.resend_sent_at IS NULL OR l.resend_sent_at = '')
          AND (l.resend_queued_at IS NULL OR l.resend_queued_at = '')
          AND (
            (l.email_sent_at IS NOT NULL AND l.email_sent_at != '')
            OR lower(l.email) IN (
              SELECT lower(lead_email) FROM email_campaigns WHERE status = 'sent'
            )
          )
        """
    )
    sent_today = await count_resend_sent_today(db)
    rq = int((queued or {}).get("c", 0) or 0)
    remaining_today = max(0, RESEND_DAILY_CAP - sent_today - rq)
    return {
        "resend_queued": rq,
        "resend_sent_total": int((sent or {}).get("c", 0) or 0),
        "resend_sent_today": sent_today,
        "resend_daily_cap": RESEND_DAILY_CAP,
        "resend_daily_remaining": remaining_today,
        "resend_eligible": int((eligible or {}).get("c", 0) or 0),
    }


async def queue_oldest_leads_for_resend(db: Database, limit: int = RESEND_QUEUE_BATCH_DEFAULT) -> int:
    """Mark oldest previously-sent leads for automatic resend (5-min worker)."""
    sent_today = await count_resend_sent_today(db)
    queued_now = await db.fetch_one(
        """
        SELECT COUNT(*) AS c FROM leads
        WHERE resend_queued_at IS NOT NULL AND resend_queued_at != ''
          AND (resend_sent_at IS NULL OR resend_sent_at = '')
        """
    )
    in_queue = int((queued_now or {}).get("c", 0) or 0)
    room = max(0, RESEND_DAILY_CAP - sent_today - in_queue)
    if room <= 0:
        return 0
    limit = max(1, min(int(limit), RESEND_DAILY_CAP, room))
    rows = await db.fetch_all(
        """
        SELECT l.id FROM leads l
        INNER JOIN (
            SELECT lower(lead_email) AS em, MIN(sent_at) AS first_sent
            FROM email_campaigns
            WHERE status = 'sent'
            GROUP BY lower(lead_email)
        ) c ON lower(l.email) = c.em
        WHERE (l.resend_sent_at IS NULL OR l.resend_sent_at = '')
          AND (l.resend_queued_at IS NULL OR l.resend_queued_at = '')
          AND l.email IS NOT NULL AND l.email != ''
        ORDER BY c.first_sent ASC
        LIMIT ?
        """,
        [limit],
    )
    if not rows:
        # Leads sent manually with email_sent_at but no campaign row
        rows = await db.fetch_all(
            """
            SELECT id FROM leads
            WHERE email IS NOT NULL AND email != ''
              AND email_sent_at IS NOT NULL AND email_sent_at != ''
              AND (resend_sent_at IS NULL OR resend_sent_at = '')
              AND (resend_queued_at IS NULL OR resend_queued_at = '')
            ORDER BY email_sent_at ASC
            LIMIT ?
            """,
            [limit],
        )
    if not rows:
        return 0
    now = datetime.now(timezone.utc).isoformat()
    ids = [int(r["id"]) for r in rows if r.get("id") is not None]
    for lead_id in ids:
        await db.execute(
            "UPDATE leads SET resend_queued_at = ? WHERE id = ?",
            [now, lead_id],
        )
    return len(ids)


async def resend_queued_leads(db: Database, limit: int = 1) -> list[dict[str, Any]]:
    """Leads waiting in resend queue (oldest first send date)."""
    return await db.fetch_all(
        """
        SELECT l.* FROM leads l
        LEFT JOIN (
            SELECT lower(lead_email) AS em, MIN(sent_at) AS first_sent
            FROM email_campaigns
            WHERE status = 'sent'
            GROUP BY lower(lead_email)
        ) c ON lower(l.email) = c.em
        WHERE l.resend_queued_at IS NOT NULL AND l.resend_queued_at != ''
          AND (l.resend_sent_at IS NULL OR l.resend_sent_at = '')
          AND l.email IS NOT NULL AND l.email != ''
        ORDER BY COALESCE(c.first_sent, l.email_sent_at, l.resend_queued_at) ASC
        LIMIT ?
        """,
        [max(1, min(limit, 50))],
    )


async def unsent_leads(
    db: Database,
    limit: int = 5,
    min_need_score: int = 20,
) -> list[dict[str, Any]]:
    return await db.fetch_all(
        """
        SELECT * FROM leads
        WHERE email IS NOT NULL AND email != ''
          AND email NOT IN (
            SELECT lead_email FROM email_campaigns
            WHERE status IN ('sent', 'suppressed', 'invalid_mailbox', 'skipped', 'failed')
          )
          AND need_score >= ?
        ORDER BY need_score DESC, created_at ASC
        LIMIT ?
        """,
        [min_need_score, limit],
    )


# ── India Business Owner Leads (india_leads table) ───────────────────────────


def _phone_dedup_key(phone: str) -> str:
    digits = "".join(c for c in (phone or "") if c.isdigit())
    if not digits:
        return ""
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits


class IndiaDedupSets:
    def __init__(self) -> None:
        self.phones: set[str] = set()
        self.emails: set[str] = set()
        self.urls: set[str] = set()
        self.business_cities: set[tuple[str, str]] = set()


async def load_india_dedup_sets(db: Database) -> IndiaDedupSets:
    sets = IndiaDedupSets()
    rows = await db.fetch_all(
        "SELECT business_name, contact_number, email, city, source_url FROM india_leads"
    )
    for row in rows:
        pk = _phone_dedup_key(row.get("contact_number") or "")
        if len(pk) >= 10:
            sets.phones.add(pk)
        email = (row.get("email") or "").lower().strip()
        if email:
            sets.emails.add(email)
        url = (row.get("source_url") or "").strip().lower()
        if url:
            sets.urls.add(url)
        bname = (row.get("business_name") or "").strip().lower()
        city = (row.get("city") or "").strip().lower()
        if bname and not is_junk_company_name(bname):
            sets.business_cities.add((bname, city))
    return sets


def is_duplicate_india_lead(row: dict[str, Any], sets: IndiaDedupSets) -> bool:
    pk = _phone_dedup_key(row.get("contact_number") or "")
    if len(pk) >= 10 and pk in sets.phones:
        return True
    email = (row.get("email") or "").lower().strip()
    if email and email in sets.emails:
        return True
    url = (row.get("source_url") or "").strip().lower()
    if url and url in sets.urls:
        return True
    bname = (row.get("business_name") or "").strip().lower()
    city = (row.get("city") or "").strip().lower()
    if bname and (bname, city) in sets.business_cities:
        return True
    return False


def register_seen_india_lead(row: dict[str, Any], sets: IndiaDedupSets) -> None:
    pk = _phone_dedup_key(row.get("contact_number") or "")
    if len(pk) >= 10:
        sets.phones.add(pk)
    email = (row.get("email") or "").lower().strip()
    if email:
        sets.emails.add(email)
    url = (row.get("source_url") or "").strip().lower()
    if url:
        sets.urls.add(url)
    bname = (row.get("business_name") or "").strip().lower()
    city = (row.get("city") or "").strip().lower()
    if bname and not is_junk_company_name(bname):
        sets.business_cities.add((bname, city))


async def insert_india_lead(db: Database, lead: dict[str, Any]) -> int | None:
    bname = (lead.get("business_name") or "").strip()
    phone = (lead.get("contact_number") or "").strip()
    source_url = (lead.get("source_url") or "").strip()
    if not bname or not phone or not source_url:
        return None

    need_tags = lead.get("need_tags") or ""
    if isinstance(need_tags, list):
        need_tags = ",".join(need_tags)

    raw = lead.get("raw_json") or ""
    if isinstance(raw, (dict, list)):
        raw = json.dumps(raw)

    result = await db.execute(
        """
        INSERT OR IGNORE INTO india_leads (
            business_name, owner_name, business_category, contact_number,
            email, address, city, state, source_platform, source_url,
            website, need_score, need_tags, verification_notes,
            source_prompt, raw_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            bname,
            (lead.get("owner_name") or "").strip(),
            (lead.get("business_category") or "").strip(),
            phone,
            (lead.get("email") or "").strip(),
            (lead.get("address") or "").strip(),
            (lead.get("city") or "").strip(),
            (lead.get("state") or "").strip(),
            (lead.get("source_platform") or "Google Maps").strip(),
            source_url,
            (lead.get("website") or "").strip(),
            int(lead.get("need_score") or 0),
            need_tags,
            (lead.get("verification_notes") or "").strip(),
            (lead.get("source_prompt") or "").strip(),
            raw[:8000],
        ],
    )
    if (result.get("changes") or 0) == 0:
        return None
    return result.get("last_row_id")


async def search_india_leads(db: Database, query: str = "", limit: int = 500) -> list[dict[str, Any]]:
    if query.strip():
        term = f"%{query.strip()}%"
        return await db.fetch_all(
            """
            SELECT * FROM india_leads
            WHERE business_name LIKE ? OR owner_name LIKE ? OR business_category LIKE ?
               OR contact_number LIKE ? OR email LIKE ? OR city LIKE ? OR state LIKE ?
               OR address LIKE ? OR source_platform LIKE ?
            ORDER BY need_score DESC, created_at DESC
            LIMIT ?
            """,
            [term, term, term, term, term, term, term, term, term, limit],
        )
    return await db.fetch_all(
        "SELECT * FROM india_leads ORDER BY need_score DESC, created_at DESC LIMIT ?",
        [limit],
    )


async def get_india_lead_metrics(db: Database) -> dict[str, Any]:
    total = await db.fetch_one("SELECT COUNT(*) AS c FROM india_leads")
    with_phone = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM india_leads WHERE contact_number IS NOT NULL AND contact_number != ''"
    )
    with_email = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM india_leads WHERE email IS NOT NULL AND email != ''"
    )
    no_web = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM india_leads WHERE website IS NULL OR website = ''"
    )
    with_owner = await db.fetch_one(
        "SELECT COUNT(*) AS c FROM india_leads WHERE owner_name IS NOT NULL AND owner_name != ''"
    )
    return {
        "total_leads": (total or {}).get("c", 0),
        "with_phone": (with_phone or {}).get("c", 0),
        "with_email": (with_email or {}).get("c", 0),
        "no_website": (no_web or {}).get("c", 0),
        "with_owner": (with_owner or {}).get("c", 0),
    }


async def clear_all_india_leads(db: Database) -> dict[str, Any]:
    res = await db.execute("DELETE FROM india_leads")
    return {"deleted_india_leads": res.get("changes", 0)}


async def generate_india_leads_csv(db: Database) -> str:
    leads = await search_india_leads(db, "", limit=5000)
    fields = [
        "id",
        "business_name",
        "owner_name",
        "business_category",
        "contact_number",
        "email",
        "address",
        "city",
        "state",
        "source_platform",
        "source_url",
        "website",
        "need_score",
        "need_tags",
        "created_at",
    ]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fields, extrasaction="ignore")
    writer.writeheader()
    for row in leads:
        writer.writerow({k: row.get(k, "") for k in fields})
    return buf.getvalue()


async def load_india_settings(db: Database) -> dict[str, Any]:
    rows = await db.fetch_all("SELECT key, value FROM settings WHERE key LIKE 'india_%'")
    data = {r["key"]: r["value"] for r in rows}
    return {
        "schedule_enabled": str(data.get("india_schedule_enabled", "false")).lower() == "true",
        "schedule_time": data.get("india_schedule_time", "10:00"),
        "schedule_query": data.get(
            "india_schedule_query",
            "retailers, manufacturers, clinics, hotels and property dealers in India",
        ),
        "daily_target": int(data.get("india_daily_target", "50") or 50),
        "last_run_key": data.get("india_last_run_key", ""),
        "last_run_date": data.get("india_last_run_date", ""),
    }


async def save_india_settings(db: Database, payload: dict[str, Any]) -> None:
    mapping = {
        "india_schedule_enabled": str(bool(payload.get("schedule_enabled", False))).lower(),
        "india_schedule_time": str(payload.get("schedule_time", "10:00")),
        "india_schedule_query": str(
            payload.get(
                "schedule_query",
                "retailers, manufacturers, clinics, hotels and property dealers in India",
            )
        ),
        "india_daily_target": str(int(payload.get("daily_target", 50) or 50)),
        "india_last_run_key": str(payload.get("last_run_key", "")),
        "india_last_run_date": str(payload.get("last_run_date", "")),
    }
    for key, value in mapping.items():
        await db.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
            [key, value],
        )
