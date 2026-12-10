from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from typing import Any

from app.config import Settings, get_settings
from app.db.base import Database
from app.db.repository import (
    insert_india_lead,
    is_duplicate_india_lead,
    load_india_dedup_sets,
    load_india_settings,
    register_seen_india_lead,
    save_india_settings,
)
from app.services.discovery.india_sources import (
    INDIA_CITIES_ROTATION,
    discover_google_maps_india,
    discover_india_directories,
    discover_osm_india,
    get_last_maps_error,
    parse_india_prompt,
)
from app.services.utils import (
    DISPOSABLE_DOMAINS,
    PLACEHOLDER_DOMAINS,
    is_blocked_outreach_domain,
    is_fake_or_generic_contact_name,
    is_junk_company_name,
    looks_like_fake_email,
    sanitize_email,
    sanitize_string,
    validate_email_str,
)

# ── Indian States & Major Cities Mapping ─────────────────────────────────────

INDIAN_STATES = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh",
    "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka",
    "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram",
    "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu",
    "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
    "Delhi", "New Delhi", "Chandigarh", "Puducherry", "Jammu and Kashmir",
    "Ladakh", "Andaman and Nicobar", "Dadra and Nagar Haveli", "Daman and Diu",
]

CITY_TO_STATE = {
    "mumbai": "Maharashtra",
    "pune": "Maharashtra",
    "nagpur": "Maharashtra",
    "nashik": "Maharashtra",
    "thane": "Maharashtra",
    "navi mumbai": "Maharashtra",
    "aurangabad": "Maharashtra",
    "solapur": "Maharashtra",
    "kolhapur": "Maharashtra",
    "delhi": "Delhi",
    "new delhi": "Delhi",
    "dwarka": "Delhi",
    "rohini": "Delhi",
    "bengaluru": "Karnataka",
    "bangalore": "Karnataka",
    "mysuru": "Karnataka",
    "mysore": "Karnataka",
    "mangaluru": "Karnataka",
    "hubli": "Karnataka",
    "belagavi": "Karnataka",
    "hyderabad": "Telangana",
    "secunderabad": "Telangana",
    "warangal": "Telangana",
    "chennai": "Tamil Nadu",
    "coimbatore": "Tamil Nadu",
    "madurai": "Tamil Nadu",
    "salem": "Tamil Nadu",
    "tiruchirappalli": "Tamil Nadu",
    "trichy": "Tamil Nadu",
    "tiruppur": "Tamil Nadu",
    "ahmedabad": "Gujarat",
    "surat": "Gujarat",
    "vadodara": "Gujarat",
    "baroda": "Gujarat",
    "rajkot": "Gujarat",
    "bhavnagar": "Gujarat",
    "gandhinagar": "Gujarat",
    "vapi": "Gujarat",
    "ankleshwar": "Gujarat",
    "kolkata": "West Bengal",
    "howrah": "West Bengal",
    "siliguri": "West Bengal",
    "durgapur": "West Bengal",
    "jaipur": "Rajasthan",
    "jodhpur": "Rajasthan",
    "udaipur": "Rajasthan",
    "kota": "Rajasthan",
    "ajmer": "Rajasthan",
    "bikaner": "Rajasthan",
    "gurgaon": "Haryana",
    "gurugram": "Haryana",
    "faridabad": "Haryana",
    "panipat": "Haryana",
    "ambala": "Haryana",
    "hisar": "Haryana",
    "karnal": "Haryana",
    "rohtak": "Haryana",
    "noida": "Uttar Pradesh",
    "greater noida": "Uttar Pradesh",
    "ghaziabad": "Uttar Pradesh",
    "lucknow": "Uttar Pradesh",
    "kanpur": "Uttar Pradesh",
    "agra": "Uttar Pradesh",
    "varanasi": "Uttar Pradesh",
    "meerut": "Uttar Pradesh",
    "prayagraj": "Uttar Pradesh",
    "allahabad": "Uttar Pradesh",
    "bareilly": "Uttar Pradesh",
    "moradabad": "Uttar Pradesh",
    "indore": "Madhya Pradesh",
    "bhopal": "Madhya Pradesh",
    "jabalpur": "Madhya Pradesh",
    "gwalior": "Madhya Pradesh",
    "ujjain": "Madhya Pradesh",
    "chandigarh": "Chandigarh",
    "mohali": "Punjab",
    "ludhiana": "Punjab",
    "amritsar": "Punjab",
    "jalandhar": "Punjab",
    "patiala": "Punjab",
    "kochi": "Kerala",
    "cochin": "Kerala",
    "thiruvananthapuram": "Kerala",
    "trivandrum": "Kerala",
    "kozhikode": "Kerala",
    "thrissur": "Kerala",
    "patna": "Bihar",
    "ranchi": "Jharkhand",
    "jamshedpur": "Jharkhand",
    "bhubaneswar": "Odisha",
    "cuttack": "Odisha",
    "guwahati": "Assam",
    "dehradun": "Uttarakhand",
    "haridwar": "Uttarakhand",
    "raipur": "Chhattisgarh",
    "visakhapatnam": "Andhra Pradesh",
    "vizag": "Andhra Pradesh",
    "vijayawada": "Andhra Pradesh",
    "tirupati": "Andhra Pradesh",
    "panaji": "Goa",
    "margao": "Goa",
}

FOREIGN_INDICATORS_RE = re.compile(
    r"\b(united states|usa|u\.s\.a\.|texas|california|new york|florida|united kingdom|london|dubai|uae|"
    r"tel aviv|israel|toronto|canada|australia|sydney|melbourne|singapore|germany|berlin|pakistan|"
    r"lahore|karachi|islamabad|bangladesh|dhaka|sri lanka|colombo|nepal|kathmandu)\b",
    re.I,
)

# ── Competitor / Software / IT Agency Exclusion Rules ────────────────────────

# Note: Real estate / property / infrastructure "developers" are ALLOWED (handled safely below).
REAL_ESTATE_DEVELOPER_SAFE_RE = re.compile(
    r"\b(real\s*estate|property|housing|land|building|infra|infrastructure|township|villa|apartment|residential|commercial\s+space)\s+developers?\b",
    re.I,
)

EXCLUDED_COMPETITOR_PATTERNS = [
    r"\bsoftware\s+(?:development|company|companies|solutions|services|house|firm|consultancy|studio|engineers?)\b",
    r"\bweb\s*(?:site)?\s+(?:development|design|designing|agency|agencies|solutions|studio|company|services)\b",
    r"\bmobile\s+app(?:lication)?\s+(?:development|company|agency|studio|services|solutions)\b",
    r"\bapp\s+development\b",
    r"\bfreelance\s+(?:web|app|mobile|software|full[\s-]*stack|frontend|backend|ui/?ux)?\s*developer\b",
    r"\b(?:software|web|app|mobile|full[\s-]*stack|frontend|backend|react|flutter|node|python|java|php|wordpress|shopify|android|ios)\s+developer\b",
    r"\bit\s+(?:services|solutions|consulting|consultancy|company|companies|outsourcing|staffing|support\s+services)\b",
    r"\binformation\s+technology\s+(?:company|services|solutions|consulting)\b",
    r"\bdigital\s+(?:marketing\s+)?(?:agency|agencies|solutions)\b",
    r"\bseo\s+(?:agency|company|services)\b",
    r"\b(?:ui/ux|ui\s+ux)\s+(?:agency|studio|design\s+company|freelancer)\b",
    r"\bsaas\s+(?:company|platform|development|startup)\b",
    r"\bcloud\s+(?:consulting|migration|devops|services)\b",
    r"\bdevops\b",
    r"\bcustom\s+software\s+development\b",
    r"\berp\s+(?:software\s+)?(?:vendor|development|implementation\s+partner|company)\b",
    r"\bcrm\s+(?:software\s+)?(?:vendor|development|implementation\s+partner)\b",
    r"\b(?:tech|software)\s+consultancy\b",
    r"\b(?:bpo|kpo)\s+(?:company|services)\b",
    r"\bweb\s+hosting\b",
    r"\bwebsite\s+maker\b",
    r"\bcomputer\s+programming\b",
    r"\bdata\s+processing\s+services\b",
]
EXCLUDED_COMPETITOR_RE = re.compile("|".join(EXCLUDED_COMPETITOR_PATTERNS), re.I)

EXCLUDED_ROLE_EMAIL_LOCAL = {
    "noreply", "no-reply", "donotreply", "mailer-daemon", "postmaster",
    "abuse", "bounce", "spam", "test", "fake", "example",
}

TARGET_CATEGORY_MAP: list[tuple[str, str]] = [
    ("Retail & Wholesale", r"\b(retail|store|shop|supermarket|mart|showroom|jewel|jewellery|jewelry|apparel|garment|clothing|boutique|footwear|electronics\s+store|furniture|optical|hardware|tiles|sanitaryware|watch|gift\s+shop|departmental)\b"),
    ("Manufacturing & Distribution", r"\b(manufactur|factory|industrial|plant|fabricat|distributor|wholesaler|wholesale|supplier|packaging|textile|machinery|steel|iron|plastic|polymer|chemical|pharma\s+mfg|auto\s+parts|engineering\s+works|foundry|exports?)\b"),
    ("Real Estate & Property", r"\b(real\s*estate|property\s*dealer|properties|realtor|broker|builder|construction|housing|township|infra|architect|interior\s+design)\b"),
    ("Healthcare & Clinics", r"\b(clinic|hospital|diagnostic|pathology|lab|laboratory|dental|dentist|pharmacy|medical|nursing\s+home|healthcare|physiotherapy|eye\s+care|ayurved|homeopath|poly\s*clinic|fertility)\b"),
    ("Education & Coaching", r"\b(school|college|coaching|institute|academy|classes|tuition|training\s+centre|preschool|play\s*school|montessori|university|study\s+abroad)\b"),
    ("Hospitality & Food", r"\b(restaurant|hotel|cafe|coffee|resort|banquet|catering|bakery|sweet|mithai|dhaba|lodge|guest\s*house|cloud\s+kitchen|food\s+court|hospitality)\b"),
    ("Travel & Tourism", r"\b(travel\s+agenc|tour\s+operator|tours?\s*(?:&|and)\s*travels?|holiday|car\s+rental|taxi|cab\s+service|ticketing|visa\s+consult)\b"),
    ("Logistics & Transport", r"\b(logistics|transport|freight|courier|packers?\s*(?:&|and)\s*movers?|warehouse|warehousing|supply\s+chain|cargo|shipping|fleet|cold\s+storage)\b"),
    ("E-commerce & D2C", r"\b(e-?commerce|online\s+store|online\s+retail|d2c|direct\s+to\s+consumer)\b"),
]

FAKE_INDIAN_PHONES = {
    "9999999999", "8888888888", "7777777777", "6666666666",
    "1234567890", "0123456789", "9876543210", "0000000000", "1111111111",
}


def normalize_indian_phone(raw: str | None) -> str:
    """
    Validate and normalize an Indian business phone number.
    Returns formatted phone (e.g. '+91 9876543210' or '011-23456789') or '' if invalid/non-Indian.
    """
    text = (raw or "").strip()
    if not text:
        return ""
    # Reject explicit non-Indian country codes (e.g., +1, +44, +971, +972)
    if text.startswith("+") and not re.match(r"^\+91[\s.-]?", text):
        return ""

    digits = "".join(c for c in text if c.isdigit())
    if len(digits) < 10 or len(digits) > 13:
        return ""

    # Strip leading +91 / 91 or 0 trunk prefix
    core = digits
    if core.startswith("91") and len(core) in (12, 13):
        core = core[2:]
    elif core.startswith("0") and len(core) in (11, 12):
        core = core[1:]

    if len(core) < 10 or len(core) > 11:
        return ""

    if core in FAKE_INDIAN_PHONES or len(set(core)) <= 2:
        return ""

    # 10-digit Indian mobile (6/7/8/9xxxxxxxxx)
    if len(core) == 10 and core[0] in {"6", "7", "8", "9"}:
        return f"+91 {core}"

    # 10 or 11-digit Indian STD landline (starts with 1..8)
    if len(core) in (10, 11) and core[0] in {"1", "2", "3", "4", "5", "6", "7", "8"}:
        return f"0{core}"

    return ""


def extract_indian_city_state(address: str, city_hint: str = "") -> tuple[str, str]:
    """Parse (city, state) from Indian address and optional city_hint."""
    blob = f"{address or ''} , {city_hint or ''}".strip()
    lower = blob.lower()

    detected_state = ""
    for st in INDIAN_STATES:
        if re.search(rf"\b{re.escape(st.lower())}\b", lower):
            detected_state = "Delhi" if st.lower() == "new delhi" else st
            break

    detected_city = ""
    for c_key, c_state in CITY_TO_STATE.items():
        if re.search(rf"\b{re.escape(c_key)}\b", lower):
            detected_city = c_key.title()
            if detected_city.lower() == "bangalore":
                detected_city = "Bengaluru"
            elif detected_city.lower() == "gurgaon":
                detected_city = "Gurugram"
            if not detected_state:
                detected_state = c_state
            break

    if not detected_city and city_hint:
        detected_city = city_hint.split(",")[0].strip().title()
        if not detected_state:
            detected_state = CITY_TO_STATE.get(detected_city.lower(), "")

    return detected_city, detected_state


def is_confirmed_india_business(address: str, phone: str, city: str, state: str) -> bool:
    """Confirm the business operates in India."""
    if not normalize_indian_phone(phone):
        return False
    blob = f"{address} {city} {state}".strip()
    if FOREIGN_INDICATORS_RE.search(blob) and not state and "india" not in blob.lower():
        return False
    if state or city.lower() in CITY_TO_STATE:
        return True
    if "india" in blob.lower() or re.search(r"\b[1-8]\d{5}\b", blob):
        return True
    # Valid +91 mobile / Indian STD number + no foreign country marker
    return True if normalize_indian_phone(phone).startswith("+91") and not FOREIGN_INDICATORS_RE.search(blob) else False


def is_excluded_competitor_business(
    business_name: str,
    business_category: str,
    raw_blob: str = "",
) -> tuple[bool, str]:
    """
    Evaluate category, name, and metadata to strictly exclude software/web/app/IT agencies & developers.
    Returns (is_excluded, reason).
    """
    # Check category & metadata independently so a disguised business name can't slip through
    for field_name, text in (
        ("category", business_category or ""),
        ("name", business_name or ""),
        ("metadata", raw_blob or ""),
    ):
        if not text:
            continue
        # Remove safe "real estate developer" phrases before checking developer keywords
        cleaned = REAL_ESTATE_DEVELOPER_SAFE_RE.sub(" ", text)
        m = EXCLUDED_COMPETITOR_RE.search(cleaned)
        if m:
            return True, f"excluded_{field_name}:{m.group(0).lower()}"

    # Extra guard: Google Maps category / types like "Software company", "Website designer", "Internet marketing service"
    cat_low = (business_category or "").lower()
    if any(
        term in cat_low
        for term in (
            "software company",
            "website designer",
            "web designer",
            "internet marketing service",
            "marketing agency",
            "computer consultant",
            "it consultant",
            "computer support",
            "software vendor",
            "computer software store",
        )
    ):
        return True, f"excluded_maps_category:{cat_low[:40]}"

    return False, ""


def classify_target_business(
    business_name: str,
    business_category: str,
    raw_blob: str = "",
) -> tuple[str, int, list[str]]:
    """
    Classify the business into target SMB categories and compute project-fit need score.
    Evaluates category + metadata first, not just the name.
    """
    eval_text = f"{business_category} {raw_blob} {business_name}".lower()
    matched_cat = ""
    for label, pattern in TARGET_CATEGORY_MAP:
        if re.search(pattern, eval_text, re.I):
            matched_cat = label
            break

    if not matched_cat:
        # Clean Google Maps category if present and non-IT
        cleaned_cat = sanitize_string(business_category, 80)
        matched_cat = cleaned_cat or "Indian Business (SMB)"

    score = 40  # Baseline: verified India business with valid phone
    tags: list[str] = ["india_smb"]
    if matched_cat != "Indian Business (SMB)":
        score += 15
        tags.append(matched_cat.split("&")[0].strip().lower().replace(" ", "_"))
    return matched_cat, min(100, score), tags


def validate_optional_india_email(raw_email: str | None) -> str:
    """Keep publicly listed emails only if genuine; never invent or reject a lead for lacking one."""
    email = sanitize_email(raw_email or "")
    if not email or not validate_email_str(email):
        return ""
    local, _, domain = email.partition("@")
    if local in EXCLUDED_ROLE_EMAIL_LOCAL:
        return ""
    if domain in PLACEHOLDER_DOMAINS or domain in DISPOSABLE_DOMAINS:
        return ""
    if is_blocked_outreach_domain(domain) or looks_like_fake_email(email):
        return ""
    return email


def qualify_india_lead(raw: dict[str, Any], prompt: str = "") -> tuple[dict[str, Any] | None, str]:
    """
    Apply all strict India Business Owner filtering and verification rules.
    Returns (qualified_lead_dict_or_None, reject_reason).
    """
    business_name = sanitize_string(raw.get("business_name") or "", 200)
    if not business_name or is_junk_company_name(business_name):
        return None, "invalid_business_name"

    source_url = sanitize_string(raw.get("source_url") or "", 400)
    if not source_url:
        return None, "missing_source_url"

    # Reject directory aggregate listicles ("Top 10 Clinics in...")
    if re.match(r"^(top\s+\d+|best\s+\d+|\d+\s+best|list\s+of|justdial|indiamart|sulekha)\b", business_name, re.I):
        return None, "directory_aggregate_page"

    phone = normalize_indian_phone(raw.get("contact_number") or "")
    if not phone:
        return None, "missing_or_invalid_indian_phone"

    address = sanitize_string(raw.get("address") or "", 250)
    city_hint = sanitize_string(raw.get("city_hint") or "", 80)
    city, state = extract_indian_city_state(address, city_hint)
    if not is_confirmed_india_business(address, phone, city, state):
        return None, "not_confirmed_india"

    raw_cat = sanitize_string(raw.get("business_category") or "", 120)
    raw_obj = raw.get("raw_json")
    raw_blob = json.dumps(raw_obj) if isinstance(raw_obj, (dict, list)) else str(raw_obj or "")

    excluded, excl_reason = is_excluded_competitor_business(business_name, raw_cat, raw_blob)
    if excluded:
        return None, excl_reason

    category, need_score, need_tags = classify_target_business(business_name, raw_cat, raw_blob)

    owner_name = sanitize_string(raw.get("owner_name") or "", 120)
    if owner_name and is_fake_or_generic_contact_name(owner_name, business_name):
        owner_name = ""

    email = validate_optional_india_email(raw.get("email") or "")
    website = sanitize_string(raw.get("website") or "", 250)

    if not website:
        need_score = min(100, need_score + 20)
        need_tags.append("no_website_prospect")
    if owner_name:
        need_score = min(100, need_score + 10)
    if email:
        need_score = min(100, need_score + 10)

    platform = sanitize_string(raw.get("source_platform") or "Google Maps", 60)

    lead = {
        "business_name": business_name,
        "owner_name": owner_name,
        "business_category": category,
        "contact_number": phone,
        "email": email,
        "address": address,
        "city": city,
        "state": state,
        "source_platform": platform,
        "source_url": source_url,
        "website": website,
        "need_score": need_score,
        "need_tags": ",".join(dict.fromkeys(need_tags)),
        "verification_notes": f"verified_india_phone|{platform.lower().replace(' ', '_')}",
        "source_prompt": sanitize_string(prompt, 300),
        "raw_json": raw_blob[:8000],
    }
    return lead, "ok"


def _sse(event_type: str, message: str = "", data: dict | None = None, valid_count: int | None = None) -> dict:
    payload: dict[str, Any] = {"type": event_type}
    if message:
        payload["message"] = message
    if data is not None:
        payload["data"] = data
    if valid_count is not None:
        payload["valid_count"] = valid_count
    return payload


async def india_scrape_pipeline(
    prompt: str,
    db: Database,
    settings: Settings | None = None,
    target_count: int = 50,
) -> AsyncIterator[dict[str, Any]]:
    """
    Real-time India Business Owner discovery pipeline:
    1) Primary: Google Maps (Serper /maps & /places, gl=in)
    2) Secondary: Justdial, IndiaMART, Sulekha, TradeIndia
    3) Tertiary: OpenStreetMap Overpass India
    Strictly excludes IT/software/web/mobile agencies and requires a verified Indian phone number.
    """
    settings = settings or get_settings()
    target_count = max(1, min(int(target_count or 50), 200))
    niche, cities = parse_india_prompt(prompt)
    dedup = await load_india_dedup_sets(db)
    saved = 0
    rejected_competitors = 0
    rejected_no_phone = 0

    yield _sse(
        "log",
        f"🇮🇳 Starting India Business Owner Agent | Niche='{niche}' | Cities={', '.join(cities)} | Target={target_count}",
    )
    yield _sse(
        "log",
        "Strict rules active: India-only, verified phone required, zero software/web/app/IT agencies.",
    )

    # Channel 1: Google Maps India (Primary)
    for city in cities:
        if saved >= target_count:
            break
        yield _sse("log", f"📍 Channel 1 (Google Maps): Searching '{niche}' in {city}...")
        candidates = await discover_google_maps_india(niche, city, settings, pages=2)
        err = get_last_maps_error()
        if err and not candidates:
            yield _sse("log", f"Google Maps note ({city}): {err}")
        yield _sse("log", f"Google Maps candidates in {city}: {len(candidates)}")

        for raw in candidates:
            lead, reason = qualify_india_lead(raw, prompt=prompt)
            if not lead:
                if reason.startswith("excluded_"):
                    rejected_competitors += 1
                elif "phone" in reason:
                    rejected_no_phone += 1
                continue
            if is_duplicate_india_lead(lead, dedup):
                continue
            row_id = await insert_india_lead(db, lead)
            if not row_id:
                continue
            lead["id"] = row_id
            register_seen_india_lead(lead, dedup)
            saved += 1
            yield _sse(
                "lead",
                message=f"[Google Maps] {lead['business_name']} · {lead['contact_number']} ({lead['city'] or 'India'})",
                data=lead,
                valid_count=saved,
            )
            if saved >= target_count:
                yield _sse(
                    "done",
                    f"Completed with {saved} verified India business owner leads (filtered out {rejected_competitors} IT/dev competitors, {rejected_no_phone} without phone).",
                    valid_count=saved,
                )
                return

    # Channel 2: Justdial, IndiaMART, Sulekha, TradeIndia
    for city in cities[:3]:
        if saved >= target_count:
            break
        yield _sse("log", f"📒 Channel 2 (Justdial / IndiaMART / Sulekha): Searching '{niche}' in {city}...")
        dir_candidates = await discover_india_directories(niche, city, settings, limit=18)
        yield _sse("log", f"Directory candidates in {city}: {len(dir_candidates)}")
        for raw in dir_candidates:
            lead, reason = qualify_india_lead(raw, prompt=prompt)
            if not lead:
                if reason.startswith("excluded_"):
                    rejected_competitors += 1
                elif "phone" in reason:
                    rejected_no_phone += 1
                continue
            if is_duplicate_india_lead(lead, dedup):
                continue
            row_id = await insert_india_lead(db, lead)
            if not row_id:
                continue
            lead["id"] = row_id
            register_seen_india_lead(lead, dedup)
            saved += 1
            yield _sse(
                "lead",
                message=f"[{lead['source_platform']}] {lead['business_name']} · {lead['contact_number']}",
                data=lead,
                valid_count=saved,
            )
            if saved >= target_count:
                yield _sse(
                    "done",
                    f"Completed with {saved} verified India business owner leads (filtered out {rejected_competitors} IT/dev competitors).",
                    valid_count=saved,
                )
                return

    # Channel 3: OpenStreetMap Overpass India
    for city in cities[:2]:
        if saved >= target_count:
            break
        yield _sse("log", f"🗺️ Channel 3 (OpenStreetMap India): Scanning '{city}' local businesses with phones...")
        osm_candidates = await discover_osm_india(niche, city, limit=25)
        for raw in osm_candidates:
            lead, reason = qualify_india_lead(raw, prompt=prompt)
            if not lead:
                if reason.startswith("excluded_"):
                    rejected_competitors += 1
                continue
            if is_duplicate_india_lead(lead, dedup):
                continue
            row_id = await insert_india_lead(db, lead)
            if not row_id:
                continue
            lead["id"] = row_id
            register_seen_india_lead(lead, dedup)
            saved += 1
            yield _sse(
                "lead",
                message=f"[OSM India] {lead['business_name']} · {lead['contact_number']}",
                data=lead,
                valid_count=saved,
            )
            if saved >= target_count:
                break

    yield _sse(
        "done",
        f"India scrape finished: saved {saved} genuine business owner leads (excluded {rejected_competitors} IT/agency listings, {rejected_no_phone} missing phone).",
        valid_count=saved,
    )


async def run_autonomous_india_scrape_job(
    db: Database,
    query: str,
    target_count: int = 50,
    settings: Settings | None = None,
) -> int:
    settings = settings or get_settings()
    saved = 0
    async for ev in india_scrape_pipeline(query, db, settings, target_count=target_count):
        if ev.get("type") == "lead":
            saved += 1
    now = datetime.now(timezone.utc)
    cur = await load_india_settings(db)
    cur["last_run_date"] = now.date().isoformat()
    cur["last_run_key"] = f"{now.date().isoformat()}_{cur.get('schedule_time', '10:00')}"
    await save_india_settings(db, cur)
    return saved
