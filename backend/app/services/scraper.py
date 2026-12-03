from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser

import httpx

from app.config import Settings, get_settings
from app.db.base import Database
from app.db.repository import (
    insert_lead,
    is_duplicate_lead,
    load_dedup_sets,
    load_settings,
    register_seen_lead,
    save_settings,
)
from app.services.discovery.directories import discover_india_directory_leads
from app.services.discovery.gemini import discover_leads_with_gemini
from app.services.discovery.osm import discover_osm_businesses
from app.services.parser import find_contact_page_urls, parse_html_deep
from app.services.qualifier import qualify_lead, website_status_from_probe
from app.services.search import discover_search_targets, interpret_lead_prompt
from app.services.discovery.hunter import hunter_find_email
from app.services.utils import (
    extract_domain,
    is_blocked_outreach_domain,
    is_excluded_domain,
    is_strict_genuine_lead,
    looks_like_fake_email,
    normalize_linkedin_url,
    pick_best_person_email,
    sanitize_email,
    sanitize_string,
    validate_genuine_email,
    validate_genuine_phone,
)
from app.services.verifier import verify_business_email

USER_AGENT = "LeadScraperAI/2.0 (+https://localhost; respectful-research-bot)"
_robots_cache: dict[str, RobotFileParser] = {}


async def _allowed_by_robots(url: str) -> bool:
    try:
        parsed = urlparse(url)
        base = f"{parsed.scheme}://{parsed.netloc}"
        if base not in _robots_cache:
            rp = RobotFileParser()
            robots_url = f"{base}/robots.txt"
            async with httpx.AsyncClient(timeout=8.0, headers={"User-Agent": USER_AGENT}) as client:
                r = await client.get(robots_url)
                if r.status_code >= 400:
                    # If robots missing, be conservative but allow homepage-level fetches
                    rp.parse("")
                else:
                    rp.parse(r.text.splitlines())
            _robots_cache[base] = rp
        return _robots_cache[base].can_fetch(USER_AGENT, url)
    except Exception:
        return True


async def fetch_page_html(url: str) -> tuple[str, str, bool, str]:
    """Returns html, final_url, ok, error."""
    if not url.startswith("http"):
        return "", url, False, "invalid_url"
    if not await _allowed_by_robots(url):
        return "", url, False, "robots_disallowed"
    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT},
        ) as client:
            r = await client.get(url)
            if r.status_code >= 400:
                return "", str(r.url), False, f"http_{r.status_code}"
            ctype = r.headers.get("content-type", "")
            if "text/html" not in ctype and "application/xhtml" not in ctype:
                return "", str(r.url), False, "not_html"
            return r.text, str(r.url), True, ""
    except Exception as e:
        return "", url, False, str(e)[:120]


async def crawl_and_extract(url: str) -> tuple[dict[str, Any], str]:
    html, final_url, ok, err = await fetch_page_html(url)
    status = website_status_from_probe(ok, final_url, err)
    if not ok:
        return {
            "company_name": "",
            "contact_name": "",
            "email": "",
            "phone": "",
            "website": final_url if final_url.startswith("http") else "",
            "website_status": status,
            "source_url": url,
            "linkedin": "",
            "twitter": "",
            "instagram": "",
            "facebook": "",
            "address": "",
        }, ""

    parsed = parse_html_deep(html, final_url)
    # Follow a couple of contact pages
    for contact_url in find_contact_page_urls(html, final_url, limit=2):
        c_html, c_final, c_ok, _ = await fetch_page_html(contact_url)
        if not c_ok:
            continue
        c_parsed = parse_html_deep(c_html, c_final)
        if not parsed.get("email") and c_parsed.get("email"):
            parsed["email"] = c_parsed["email"]
            parsed["emails"] = c_parsed.get("emails") or [c_parsed["email"]]
        if not parsed.get("phone") and c_parsed.get("phone"):
            parsed["phone"] = c_parsed["phone"]
        if not parsed.get("contact_name") and c_parsed.get("contact_name"):
            parsed["contact_name"] = c_parsed["contact_name"]
        for k in ("linkedin", "twitter", "instagram", "facebook"):
            if not parsed.get(k) and c_parsed.get(k):
                parsed[k] = c_parsed[k]
    parsed["website_status"] = status
    parsed["source_url"] = url
    return parsed, html


def _sse(event_type: str, message: str = "", data: dict | None = None, valid_count: int | None = None) -> dict:
    payload: dict[str, Any] = {"type": event_type}
    if message:
        payload["message"] = message
    if data is not None:
        payload["data"] = data
    if valid_count is not None:
        payload["valid_count"] = valid_count
    return payload


async def _resolve_real_email(
    lead: dict[str, Any],
    settings: Settings,
    *,
    page_html: str = "",
) -> dict[str, Any]:
    """Crawl/Hunter enrichment — never invent emails."""
    email = (lead.get("email") or "").strip().lower()
    if email and (looks_like_fake_email(email) or not validate_genuine_email(email)):
        email = ""

    # 1) Parse emails from already-fetched HTML — prefer person/owner inboxes
    if not email and page_html:
        from app.services.parser import parse_html_deep

        parsed = parse_html_deep(page_html, lead.get("website") or lead.get("source_url") or "")
        candidates = list(parsed.get("emails") or [])
        if parsed.get("email"):
            candidates.insert(0, parsed["email"])
        email = pick_best_person_email(candidates)

    # 2) Crawl company website contact/about/team pages
    website = lead.get("website") or ""
    web_domain = extract_domain(website)
    if (
        not email
        and website.startswith("http")
        and not is_excluded_domain(web_domain)
        and not is_blocked_outreach_domain(web_domain)
    ):
        parsed, html = await crawl_and_extract(website)
        candidates = list(parsed.get("emails") or [])
        if parsed.get("email"):
            candidates.insert(0, parsed["email"])
        email = pick_best_person_email(candidates)
        if not lead.get("phone") and parsed.get("phone") and validate_genuine_phone(parsed.get("phone")):
            lead["phone"] = parsed["phone"]
        if not lead.get("contact_name") and parsed.get("contact_name"):
            lead["contact_name"] = parsed["contact_name"]
        li = normalize_linkedin_url(parsed.get("linkedin") or "")
        if li:
            lead["linkedin"] = li
        page_html = html or page_html

    domain = lead.get("domain") or web_domain

    # 3) Apollo enrich — decision-maker work email (best for abroad owners)
    if (
        not email
        and settings.apollo_api_key
        and (lead.get("contact_name") or lead.get("apollo_id"))
        and (domain or lead.get("company_name"))
    ):
        from app.services.discovery.apollo import apollo_enrich_person

        found = await apollo_enrich_person(
            settings,
            person_id=str(lead.get("apollo_id") or ""),
            name=lead.get("contact_name") or "",
            domain=domain,
            organization_name=lead.get("company_name") or "",
        )
        cand = (found or {}).get("email") or ""
        if cand and validate_genuine_email(cand):
            email = cand
            lead["email_confidence"] = max(float(lead.get("email_confidence") or 0), 0.85)
            if found.get("title") and not lead.get("title"):
                lead["title"] = found["title"]
            if found.get("linkedin") and not lead.get("linkedin"):
                lead["linkedin"] = normalize_linkedin_url(found["linkedin"])

    # 4) Hunter — personal emails only
    if (
        not email
        and domain
        and not is_excluded_domain(domain)
        and not is_blocked_outreach_domain(domain)
    ):
        found = await hunter_find_email(
            settings,
            domain=domain,
            full_name=lead.get("contact_name") or "",
            company=lead.get("company_name") or "",
        )
        cand = (found or {}).get("email") or ""
        if cand and validate_genuine_email(cand):
            email = cand
            lead["email_confidence"] = max(
                float(lead.get("email_confidence") or 0),
                float((found or {}).get("score") or 0) / 100.0,
            )

    lead["email"] = email if email and validate_genuine_email(email) else ""
    return lead


async def _enrich_and_gate(
    raw: dict[str, Any],
    *,
    prompt: str,
    settings: Settings,
    page_html: str = "",
) -> dict[str, Any] | None:
    lead = {
        "source_url": raw.get("source_url") or "",
        "company_name": sanitize_string(raw.get("company_name") or "", 200),
        "contact_name": sanitize_string(raw.get("contact_name") or "", 120),
        "email": sanitize_email(raw.get("email") or ""),
        "phone": sanitize_string(raw.get("phone") or "", 40),
        "website": raw.get("website") or "",
        "website_status": raw.get("website_status") or "",
        "domain": extract_domain(raw.get("website") or raw.get("source_url") or ""),
        "address": sanitize_string(raw.get("address") or "", 250),
        "linkedin": normalize_linkedin_url(raw.get("linkedin") or raw.get("source_url") or ""),
        "twitter": raw.get("twitter") or "",
        "instagram": raw.get("instagram") or "",
        "facebook": raw.get("facebook") or "",
        "location": raw.get("location") or raw.get("address") or "",
        "industry": raw.get("industry") or "",
        "source_prompt": prompt,
        "raw_json": raw.get("raw_json") or raw,
        "email_confidence": 0.0,
    }

    if not lead["company_name"]:
        return None

    if lead["domain"] and (
        (is_excluded_domain(lead["domain"]) and "linkedin.com/in/" not in lead["source_url"])
        or is_blocked_outreach_domain(lead["domain"])
    ):
        return None

    # Drop placeholder phones from AI hallucinations
    if lead["phone"] and not validate_genuine_phone(lead["phone"]):
        lead["phone"] = ""

    # LinkedIn is optional — never keep broken/fake profile URLs
    lead["linkedin"] = normalize_linkedin_url(lead.get("linkedin") or "")

    # Resolve a REAL person email (website crawl + Hunter). Never invent.
    ai_email = lead["email"]
    if ai_email and not validate_genuine_email(ai_email):
        lead["email"] = ""
        ai_email = ""
    lead = await _resolve_real_email(lead, settings, page_html=page_html)

    if not lead.get("email") and ai_email and validate_genuine_email(ai_email):
        lead["email"] = ai_email

    if not lead.get("email") or not validate_genuine_email(lead["email"]):
        return None  # Person email on commercial domain required

    v = await verify_business_email(lead["email"], settings)
    lead["email"] = v.clean_email
    lead["email_confidence"] = max(float(lead.get("email_confidence") or 0), float(v.confidence or 0))
    lead["verification_status"] = v.verification_status
    lead["verified_at"] = v.checked_at

    if (
        not validate_genuine_email(lead["email"])
        or v.verification_status == "invalid"
        or v.confidence < settings.min_email_confidence
        or v.is_role_based
        or v.is_disposable
        or v.is_placeholder
        or is_blocked_outreach_domain(lead["email"].split("@")[-1])
    ):
        return None

    # Qualification (need for development services)
    q = qualify_lead(lead, page_html=page_html, geo_priority=settings.geo_priority)
    lead["need_score"] = q.need_score
    lead["need_tags"] = ",".join(q.need_tags)
    lead["industry"] = q.industry or lead["industry"]
    lead["location"] = q.location or lead["location"]
    lead["company_size_band"] = q.company_size_band
    lead["score"] = q.need_score
    lead["raw_json"] = json.dumps(
        {
            "seed": raw if not isinstance(raw.get("raw_json"), dict) else raw.get("raw_json"),
            "qualification_reasons": q.reasons,
            "email_source": "verified_person",
        }
    )[:8000]

    # Require genuine person email + enough need signal to be worth outreach
    if not validate_genuine_email(lead["email"]) or not lead.get("company_name"):
        return None
    if is_strict_genuine_lead(lead) and lead["need_score"] >= 20:
        return lead
    if lead["need_score"] >= 25:
        return lead
    return None


async def scrape_pipeline(
    prompt: str,
    db: Database,
    settings: Settings | None = None,
    target_count: int = 25,
) -> AsyncIterator[dict[str, Any]]:
    settings = settings or get_settings()
    target_count = max(1, min(int(target_count or settings.daily_target_default), 200))
    intent = interpret_lead_prompt(prompt, settings.geo_priority)
    dedup = await load_dedup_sets(db)
    saved = 0

    yield _sse(
        "log",
        f"Starting abroad decision-maker scrape. Target={target_count}. Prompt={intent.raw_prompt}",
    )
    yield _sse(
        "log",
        "ICP: USA/Israel/UK/UAE/CA/AU owners & founders only — person emails, no .gov/.org/support inboxes.",
    )

    from app.services.discovery.apollo import discover_leads_with_apollo, get_last_apollo_error
    from app.services.discovery.gemini import get_last_gemini_error
    from app.services.discovery.openai_discover import (
        discover_leads_with_openai,
        get_last_openai_error,
    )
    from app.services.discovery.serper import get_last_serper_error

    # 0) Apollo — abroad owners/founders with verifiable emails (primary channel)
    yield _sse("log", "Channel 0/5: Apollo decision-makers (abroad owners/founders)…")
    apollo_leads = await discover_leads_with_apollo(prompt, settings, limit=min(target_count, 20))
    apollo_err = get_last_apollo_error()
    if apollo_err:
        yield _sse("log", f"Apollo note: {apollo_err}")
    yield _sse("log", f"Apollo candidates: {len(apollo_leads)}")
    for row in apollo_leads:
        row["source_prompt"] = prompt
        if row.get("title") and not row.get("industry"):
            row["industry"] = row.get("title")
        lead = await _enrich_and_gate(row, prompt=prompt, settings=settings)
        if not lead or is_duplicate_lead(lead, dedup):
            continue
        # Boost Apollo owner/founder leads
        lead["need_score"] = max(int(lead.get("need_score") or 0), 45)
        lead["score"] = lead["need_score"]
        if row.get("title"):
            lead["industry"] = lead.get("industry") or row["title"]
            raw = lead.get("raw_json")
            try:
                import json as _json

                blob = _json.loads(raw) if isinstance(raw, str) and raw else (raw or {})
                if isinstance(blob, dict):
                    blob["title"] = row["title"]
                    lead["raw_json"] = _json.dumps(blob)[:8000]
            except Exception:
                pass
        try:
            await insert_lead(db, lead)
        except Exception as exc:
            yield _sse("log", f"DB insert failed for {lead.get('company_name')}: {exc}")
            continue
        register_seen_lead(lead, dedup)
        saved += 1
        yield _sse(
            "lead",
            message=f"Apollo owner lead: {lead['company_name']} <{lead['email']}>",
            data=lead,
            valid_count=saved,
        )
        if saved >= target_count:
            yield _sse("done", f"Reached target with {saved} decision-maker leads.", valid_count=saved)
            return

    # 1) Search + website crawl (supporting channel)
    yield _sse("log", "Channel 1/5: Search + website contact crawl (real emails)…")
    targets = await discover_search_targets(intent, settings)
    serper_err = get_last_serper_error()
    if serper_err:
        yield _sse("log", f"Serper note: {serper_err}")
    yield _sse("log", f"Search targets found: {len(targets)}")
    for t in targets:
        url = t.get("url") or ""
        domain = extract_domain(url)
        if not url or is_excluded_domain(domain) or is_blocked_outreach_domain(domain):
            continue
        if "linkedin.com" in domain:
            continue  # LinkedIn pages are not email sources
        parsed, html = await crawl_and_extract(url)
        parsed["source_prompt"] = prompt
        parsed["source_url"] = url
        if not parsed.get("company_name"):
            parsed["company_name"] = sanitize_string(t.get("title") or domain, 150)
        if not parsed.get("website"):
            parsed["website"] = f"https://{domain}" if domain else url
        lead = await _enrich_and_gate(parsed, prompt=prompt, settings=settings, page_html=html)
        if not lead or is_duplicate_lead(lead, dedup):
            continue
        try:
            await insert_lead(db, lead)
        except Exception as exc:
            yield _sse("log", f"DB insert failed for {lead.get('company_name')}: {exc}")
            continue
        register_seen_lead(lead, dedup)
        saved += 1
        yield _sse(
            "lead",
            message=f"Email lead: {lead['company_name']} <{lead['email']}>",
            data=lead,
            valid_count=saved,
        )
        if saved >= target_count:
            yield _sse("done", f"Reached target with {saved} email-verified leads.", valid_count=saved)
            return
        await asyncio.sleep(0.35)

    # 2) AI company seeds → enrich emails via website/Hunter only
    yield _sse("log", "Channel 2/4: AI company seeds (email via website/Hunter only)…")
    ai_leads = await discover_leads_with_gemini(
        intent.raw_prompt, settings, limit=min(15, target_count)
    )
    if not ai_leads:
        err = get_last_gemini_error()
        yield _sse("log", f"Gemini empty{': ' + err if err else ''}. Trying OpenAI…")
        ai_leads = await discover_leads_with_openai(
            intent.raw_prompt, settings, limit=min(15, target_count)
        )
        if not ai_leads:
            oerr = get_last_openai_error()
            yield _sse("log", f"OpenAI empty{': ' + oerr if oerr else ''}.")
        else:
            yield _sse("log", f"OpenAI returned {len(ai_leads)} company seeds")
    for g in ai_leads:
        website = (g.get("website") or "").strip()
        if not website.startswith("http"):
            continue  # without a website we cannot reliably get a real email
        g["source_url"] = website
        g["email"] = ""  # never trust AI email
        g["phone"] = g.get("phone") if validate_genuine_phone(g.get("phone")) else ""
        g["linkedin"] = ""  # never trust AI LinkedIn
        g.setdefault("website_status", "Active")
        lead = await _enrich_and_gate(g, prompt=prompt, settings=settings)
        if not lead or is_duplicate_lead(lead, dedup):
            continue
        try:
            await insert_lead(db, lead)
        except Exception as exc:
            yield _sse("log", f"DB insert failed for {lead.get('company_name')}: {exc}")
            continue
        register_seen_lead(lead, dedup)
        saved += 1
        yield _sse(
            "lead",
            message=f"Email lead: {lead['company_name']} <{lead['email']}>",
            data=lead,
            valid_count=saved,
        )
        if saved >= target_count:
            yield _sse("done", f"Reached target with {saved} email-verified leads.", valid_count=saved)
            return

    # 3) OSM businesses that have websites → enrich email
    yield _sse("log", f"Channel 3/4: OpenStreetMap businesses with websites in {intent.location or 'default city'}…")
    place = intent.location or ("New York, USA" if settings.geo_priority == "global" else "Mumbai, India")
    osm_leads = await discover_osm_businesses(place, limit=40)
    osm_with_site = [o for o in osm_leads if (o.get("website") or "").startswith("http")]
    yield _sse("log", f"OSM with website: {len(osm_with_site)} / {len(osm_leads)}")
    for o in osm_with_site:
        name = (o.get("company_name") or "").lower()
        if any(x in name for x in ("7-eleven", "mcdonald", "starbucks", "walmart", "shell", "cvs")):
            continue
        o["email"] = ""
        o["linkedin"] = ""
        lead = await _enrich_and_gate(o, prompt=prompt, settings=settings)
        if not lead or is_duplicate_lead(lead, dedup):
            continue
        try:
            await insert_lead(db, lead)
        except Exception as exc:
            yield _sse("log", f"DB insert failed for {lead.get('company_name')}: {exc}")
            continue
        register_seen_lead(lead, dedup)
        saved += 1
        yield _sse(
            "lead",
            message=f"Email lead: {lead['company_name']} <{lead['email']}>",
            data=lead,
            valid_count=saved,
        )
        if saved >= target_count:
            yield _sse("done", f"Reached target with {saved} email-verified leads.", valid_count=saved)
            return

    # 4) India directories — only when geo_priority=india (abroad mode skips this)
    if settings.geo_priority == "india":
        yield _sse("log", "Channel 4/5: India directory seeds…")
        city = intent.location or "Mumbai"
        india = await discover_india_directory_leads(intent.niche or prompt, city, settings, limit=20)
        for row in india:
            row["email"] = ""
            row["linkedin"] = ""
            lead = await _enrich_and_gate(row, prompt=prompt, settings=settings)
            if not lead or is_duplicate_lead(lead, dedup):
                continue
            try:
                await insert_lead(db, lead)
            except Exception as exc:
                yield _sse("log", f"DB insert failed for {lead.get('company_name')}: {exc}")
                continue
            register_seen_lead(lead, dedup)
            saved += 1
            yield _sse(
                "lead",
                message=f"Email lead: {lead['company_name']} <{lead['email']}>",
                data=lead,
                valid_count=saved,
            )
            if saved >= target_count:
                break
    else:
        yield _sse("log", "Channel 4/5: India directories skipped (abroad-only mode).")

    yield _sse("done", f"Scrape finished. Saved {saved} abroad decision-maker leads.", valid_count=saved)


async def run_autonomous_scrape_job(
    db: Database,
    query: str,
    target: int,
    settings: Settings | None = None,
) -> int:
    settings = settings or get_settings()
    count = 0
    async for event in scrape_pipeline(query, db, settings, target_count=target):
        if event.get("type") == "lead":
            count += 1
    app_settings = await load_settings(db)
    app_settings.last_run_date = datetime.now(timezone.utc).date().isoformat()
    app_settings.last_run_key = f"{app_settings.last_run_date}_{app_settings.schedule_time}"
    await save_settings(db, app_settings)
    return count
