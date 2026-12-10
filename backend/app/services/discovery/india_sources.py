from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import quote

import httpx
from bs4 import BeautifulSoup

from app.config import Settings
from app.services.discovery.directories import duckduckgo_html_search
from app.services.discovery.osm import discover_osm_businesses
from app.services.discovery.serper import serper_search
from app.services.utils import sanitize_email, sanitize_string, validate_email_str

INDIA_CITIES_ROTATION = [
    "Mumbai, Maharashtra",
    "Delhi, Delhi",
    "Bengaluru, Karnataka",
    "Pune, Maharashtra",
    "Ahmedabad, Gujarat",
    "Hyderabad, Telangana",
    "Chennai, Tamil Nadu",
    "Surat, Gujarat",
    "Jaipur, Rajasthan",
    "Kolkata, West Bengal",
    "Gurgaon, Haryana",
    "Noida, Uttar Pradesh",
    "Indore, Madhya Pradesh",
    "Lucknow, Uttar Pradesh",
    "Coimbatore, Tamil Nadu",
    "Nagpur, Maharashtra",
    "Chandigarh",
    "Vadodara, Gujarat",
    "Kochi, Kerala",
    "Ludhiana, Punjab",
]

INDIAN_PHONE_TEXT_RE = re.compile(
    r"(?:(?:\+?91[\s.-]?)|0)?(?:[6-9]\d{4}[\s.-]?\d{5}|[6-9]\d{9}|[1-8]\d{1,3}[\s.-]?\d{6,8})"
)
EMAIL_TEXT_RE = re.compile(
    r"(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})(?![A-Za-z0-9._%+-])"
)
OWNER_TEXT_RE = re.compile(
    r"(?:owner|founder|proprietor|director|md|partner|contact\s*person)\s*[:\-–]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})",
    re.I,
)

DIRECTORY_HOSTS = ("justdial.com", "indiamart.com", "sulekha.com", "tradeindia.com")

_LAST_MAPS_ERROR = ""


def get_last_maps_error() -> str:
    return _LAST_MAPS_ERROR


def parse_india_prompt(prompt: str) -> tuple[str, list[str]]:
    """Extract (niche, target_cities) from an India lead discovery prompt."""
    raw = (prompt or "").strip()
    if not raw:
        return "retailers, manufacturers, clinics, hotels", INDIA_CITIES_ROTATION[:5]

    lower = raw.lower()
    city_match = re.search(
        r"\bin\s+([A-Za-z][A-Za-z\s,/-]{1,60}?)(?=\s+(?:needing|need|needs|without|with|from|on|via|contact|phone|$))",
        raw,
        re.I,
    )
    if not city_match:
        city_match = re.search(r"\bin\s+([A-Za-z][A-Za-z\s,/-]{1,60})$", raw, re.I)

    loc = ""
    niche = raw
    if city_match:
        loc = city_match.group(1).strip(" ,.-")
        niche = (raw[: city_match.start()] + " " + raw[city_match.end() :]).strip(" ,.-")

    niche = re.sub(
        r"\b(google\s*maps?|justdial|indiamart|sulekha|tradeindia|india|only|business\s*owners?|contact\s*numbers?|phone\s*numbers?)\b",
        " ",
        niche,
        flags=re.I,
    )
    niche = re.sub(r"\s+", " ", niche).strip(" ,.-")
    if not niche:
        niche = "manufacturers, retailers, clinics, hotels"

    if loc and loc.lower() not in {"india", "all india", "across india", "pan india"}:
        cities = [loc]
    else:
        cities = INDIA_CITIES_ROTATION[:6]

    # Also detect explicit city names mentioned anywhere in the prompt
    if len(cities) > 1:
        mentioned = []
        for c in INDIA_CITIES_ROTATION:
            city_only = c.split(",")[0].lower()
            if re.search(rf"\b{re.escape(city_only)}\b", lower):
                mentioned.append(c)
        if mentioned:
            cities = mentioned

    return niche, cities


def _build_google_maps_url(place: dict[str, Any], title: str, address: str) -> str:
    cid = str(place.get("cid") or "").strip()
    if cid:
        return f"https://www.google.com/maps?cid={cid}"
    place_id = str(place.get("placeId") or place.get("place_id") or "").strip()
    if place_id:
        return f"https://www.google.com/maps/place/?q=place_id:{place_id}"
    q = quote(f"{title} {address}".strip())
    return f"https://www.google.com/maps/search/?api=1&query={q}"


async def discover_google_maps_india(
    niche: str,
    city: str,
    settings: Settings,
    *,
    pages: int = 2,
) -> list[dict[str, Any]]:
    """
    Primary India channel: Serper Google Maps (/maps) + Places (/places) with gl=in.
    Does NOT crawl corporate websites — extracts Maps listing data only.
    """
    global _LAST_MAPS_ERROR
    _LAST_MAPS_ERROR = ""
    if not settings.serper_api_key:
        _LAST_MAPS_ERROR = "SERPER_API_KEY missing"
        return []

    query = f"{niche} in {city}, India" if "india" not in city.lower() else f"{niche} in {city}"
    out: list[dict[str, Any]] = []
    seen_keys: set[str] = set()

    async with httpx.AsyncClient(timeout=25.0) as client:
        for page in range(1, max(1, pages) + 1):
            places: list[dict[str, Any]] = []
            for endpoint in ("https://google.serper.dev/maps", "https://google.serper.dev/places"):
                try:
                    payload: dict[str, Any] = {"q": query, "gl": "in", "hl": "en"}
                    if page > 1:
                        payload["page"] = page
                    r = await client.post(
                        endpoint,
                        headers={
                            "X-API-KEY": settings.serper_api_key,
                            "Content-Type": "application/json",
                        },
                        json=payload,
                    )
                    if r.status_code != 200:
                        _LAST_MAPS_ERROR = f"Serper Maps HTTP {r.status_code}: {r.text[:140]}"
                        continue
                    data = r.json() or {}
                    places = data.get("places") or []
                    if places:
                        break
                except Exception as exc:
                    _LAST_MAPS_ERROR = str(exc)[:140]
                    continue

            if not places:
                break

            for p in places:
                title = sanitize_string(p.get("title") or p.get("name") or "", 200)
                if not title:
                    continue
                phone = sanitize_string(p.get("phoneNumber") or p.get("phone") or "", 40)
                address = sanitize_string(p.get("address") or "", 250)
                cat = sanitize_string(
                    p.get("category")
                    or (", ".join(p.get("types")[:3]) if isinstance(p.get("types"), list) else ""),
                    120,
                )
                maps_url = _build_google_maps_url(p, title, address)
                dedup_k = f"{title.lower()}|{phone}"
                if dedup_k in seen_keys:
                    continue
                seen_keys.add(dedup_k)

                out.append(
                    {
                        "business_name": title,
                        "owner_name": "",
                        "business_category": cat or niche,
                        "contact_number": phone,
                        "email": "",
                        "address": address or city,
                        "city_hint": city.split(",")[0].strip(),
                        "source_platform": "Google Maps",
                        "source_url": maps_url,
                        "website": sanitize_string(p.get("website") or "", 250),
                        "raw_json": p,
                    }
                )
    return out


def _platform_from_url(url: str) -> str:
    low = (url or "").lower()
    if "justdial.com" in low:
        return "Justdial"
    if "indiamart.com" in low:
        return "IndiaMART"
    if "sulekha.com" in low:
        return "Sulekha"
    if "tradeindia.com" in low:
        return "TradeIndia"
    return "Google Directory"


def _extract_fields_from_text(text: str) -> tuple[str, str, str]:
    """Return (phone, email, owner_name) found in public directory snippet/text."""
    phone = ""
    for m in INDIAN_PHONE_TEXT_RE.findall(text or ""):
        digits = "".join(c for c in m if c.isdigit())
        if 10 <= len(digits) <= 13:
            phone = m.strip()
            break

    email = ""
    for m in EMAIL_TEXT_RE.findall(text or ""):
        cand = sanitize_email(m)
        if cand and validate_email_str(cand):
            email = cand
            break

    owner = ""
    om = OWNER_TEXT_RE.search(text or "")
    if om:
        owner = sanitize_string(om.group(1), 80)

    return phone, email, owner


async def _fetch_directory_profile(url: str) -> tuple[str, str, str, str, str]:
    """
    Fetch a public Indian directory listing page ONLY (Justdial/IndiaMART/Sulekha/TradeIndia).
    Never fetches general business websites. Returns (phone, email, owner, address, extra_text).
    """
    low = (url or "").lower()
    if not any(host in low for host in DIRECTORY_HOSTS):
        return "", "", "", "", ""
    try:
        async with httpx.AsyncClient(
            timeout=10.0,
            follow_redirects=True,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
                "Accept-Language": "en-IN,en;q=0.9",
            },
        ) as client:
            r = await client.get(url)
            if r.status_code != 200 or "text/html" not in (r.headers.get("content-type") or ""):
                return "", "", "", "", ""
            soup = BeautifulSoup(r.text, "lxml")
            text = soup.get_text(" ", strip=True)

            phone, email, owner = _extract_fields_from_text(text)
            address = ""

            # Check JSON-LD structured business listing metadata if present
            for script in soup.find_all("script", type="application/ld+json"):
                try:
                    data = json.loads(script.string or "")
                except Exception:
                    continue
                items = data if isinstance(data, list) else [data]
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    if not phone and item.get("telephone"):
                        phone = sanitize_string(str(item["telephone"]), 40)
                    if not email and item.get("email"):
                        cand = sanitize_email(str(item["email"]))
                        if cand and validate_email_str(cand):
                            email = cand
                    if not address and isinstance(item.get("address"), dict):
                        addr_obj = item["address"]
                        parts = [
                            addr_obj.get("streetAddress") or "",
                            addr_obj.get("addressLocality") or "",
                            addr_obj.get("addressRegion") or "",
                            addr_obj.get("postalCode") or "",
                        ]
                        address = ", ".join(str(x).strip() for x in parts if x)
                    if not owner and isinstance(item.get("founder"), dict):
                        owner = sanitize_string(str(item["founder"].get("name") or ""), 80)

            return phone, email, owner, address, text[:1500]
    except Exception:
        return "", "", "", "", ""


async def discover_india_directories(
    niche: str,
    city: str,
    settings: Settings,
    *,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """
    Secondary India channel: Justdial, IndiaMART, Sulekha, TradeIndia via Serper + DDG fallback.
    """
    city_short = city.split(",")[0].strip()
    queries = [
        f"site:justdial.com {niche} {city_short} phone OR contact",
        f"site:indiamart.com {niche} {city_short}",
        f"site:sulekha.com {niche} {city_short}",
        f"site:tradeindia.com {niche} {city_short}",
    ]
    hits: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    for q in queries:
        batch = await serper_search(q, settings, num=8, gl="in")
        for h in batch:
            u = h.get("url") or ""
            if u and u not in seen_urls:
                seen_urls.add(u)
                hits.append(h)
        if len(hits) >= limit:
            break

    if len(hits) < 6:
        ddg = await duckduckgo_html_search(f"{niche} {city_short} justdial OR indiamart contact", limit=10)
        for h in ddg:
            u = h.get("url") or ""
            if u and u not in seen_urls:
                seen_urls.add(u)
                hits.append(h)

    out: list[dict[str, Any]] = []
    for hit in hits[:limit]:
        url = hit.get("url") or ""
        title = hit.get("title") or ""
        snippet = hit.get("snippet") or ""
        platform = _platform_from_url(url)

        # Clean directory listing title (e.g. "Sharma Steels in Pune - Justdial")
        clean_name = re.split(r"\s+[-|]\s+|\s+in\s+[A-Z]", title)[0]
        clean_name = sanitize_string(clean_name, 180)
        # Skip generic category aggregate pages like "Top 10 Clinics in Mumbai - Justdial"
        if re.match(r"^(top\s+\d+|best\s+\d+|\d+\s+best|list\s+of)\b", clean_name, re.I):
            continue

        phone, email, owner = _extract_fields_from_text(f"{title} {snippet}")
        address = city
        extra_text = ""

        # If snippet lacked a phone number, try reading the public directory listing page
        if not phone and any(h in url.lower() for h in DIRECTORY_HOSTS):
            p2, e2, o2, a2, extra_text = await _fetch_directory_profile(url)
            phone = p2 or phone
            email = email or e2
            owner = owner or o2
            address = a2 or address

        out.append(
            {
                "business_name": clean_name,
                "owner_name": owner,
                "business_category": niche,
                "contact_number": phone,
                "email": email,
                "address": address,
                "city_hint": city_short,
                "source_platform": platform,
                "source_url": url,
                "website": "",
                "raw_json": {"hit": hit, "excerpt": extra_text[:500]},
            }
        )
    return out


async def discover_osm_india(
    niche: str,
    city: str,
    *,
    limit: int = 25,
) -> list[dict[str, Any]]:
    """Tertiary India channel: OpenStreetMap Overpass India businesses with phone numbers."""
    place = city if "india" in city.lower() else f"{city}, India"
    rows = await discover_osm_businesses(place, radius_m=9000, limit=limit)
    out: list[dict[str, Any]] = []
    for r in rows:
        phone = sanitize_string(r.get("phone") or "", 40)
        if not phone:
            continue
        out.append(
            {
                "business_name": sanitize_string(r.get("company_name") or "", 200),
                "owner_name": sanitize_string(r.get("contact_name") or "", 120),
                "business_category": sanitize_string(r.get("industry") or niche, 120),
                "contact_number": phone,
                "email": sanitize_email(r.get("email") or ""),
                "address": sanitize_string(r.get("address") or place, 250),
                "city_hint": city.split(",")[0].strip(),
                "source_platform": "OpenStreetMap",
                "source_url": r.get("source_url") or "",
                "website": sanitize_string(r.get("website") or "", 250),
                "raw_json": r.get("raw_json") or {},
            }
        )
    return out
