"""Apollo.io decision-maker discovery + email enrichment."""

from __future__ import annotations

from typing import Any

import httpx

from app.config import Settings
from app.services.utils import extract_domain, sanitize_email, sanitize_string

_LAST_APOLLO_ERROR = ""

DECISION_TITLES = [
    "Owner",
    "Founder",
    "Co-Founder",
    "CEO",
    "Managing Director",
    "President",
    "Partner",
    "COO",
    "CTO",
    "Head of Operations",
    "Business Owner",
]

ABROAD_LOCATIONS = [
    "United States",
    "Israel",
    "United Kingdom",
    "United Arab Emirates",
    "Canada",
    "Australia",
    "Germany",
    "Singapore",
]


def get_last_apollo_error() -> str:
    return _LAST_APOLLO_ERROR


def _headers(api_key: str) -> dict[str, str]:
    return {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "X-Api-Key": api_key,
    }


async def apollo_people_search(
    settings: Settings,
    *,
    keywords: str = "",
    person_titles: list[str] | None = None,
    person_locations: list[str] | None = None,
    organization_locations: list[str] | None = None,
    employee_ranges: list[str] | None = None,
    page: int = 1,
    per_page: int = 25,
) -> list[dict[str, Any]]:
    """Find abroad decision-makers. Search itself is free; enrichment costs credits."""
    global _LAST_APOLLO_ERROR
    _LAST_APOLLO_ERROR = ""
    if not settings.apollo_api_key:
        _LAST_APOLLO_ERROR = "APOLLO_API_KEY missing"
        return []

    payload: dict[str, Any] = {
        "page": page,
        "per_page": min(max(per_page, 1), 100),
        "person_titles": person_titles or DECISION_TITLES,
        "person_seniorities": ["owner", "founder", "c_suite", "partner", "vp"],
        "contact_email_status": ["verified", "likely to engage"],
        "organization_num_employees_ranges": employee_ranges
        or ["1,10", "11,20", "21,50", "51,100", "101,200"],
    }
    locs = person_locations or organization_locations or ABROAD_LOCATIONS[:4]
    payload["person_locations"] = locs
    payload["organization_locations"] = locs
    if keywords:
        payload["q_keywords"] = keywords

    try:
        async with httpx.AsyncClient(timeout=40.0) as client:
            r = await client.post(
                "https://api.apollo.io/api/v1/mixed_people/api_search",
                headers=_headers(settings.apollo_api_key),
                json=payload,
            )
            if r.status_code >= 400:
                # Fallback to legacy search path
                r2 = await client.post(
                    "https://api.apollo.io/v1/mixed_people/search",
                    headers=_headers(settings.apollo_api_key),
                    json=payload,
                )
                if r2.status_code >= 400:
                    body = (r.text or r2.text)[:220]
                    if "Free plan" in body or "API_INACCESSIBLE" in body:
                        _LAST_APOLLO_ERROR = (
                            "Apollo Free plan blocks People Search/Enrichment API. "
                            "Upgrade Apollo to Basic+ for owner emails, or we continue with Serper+Hunter."
                        )
                    else:
                        _LAST_APOLLO_ERROR = f"apollo_search_{r.status_code}:{body[:160]}"
                    return []
                data = r2.json() or {}
            else:
                data = r.json() or {}
    except Exception as exc:  # noqa: BLE001
        _LAST_APOLLO_ERROR = str(exc)[:200]
        return []

    people = data.get("people") or data.get("contacts") or []
    out: list[dict[str, Any]] = []
    for p in people:
        org = p.get("organization") or {}
        domain = (
            extract_domain(org.get("primary_domain") or org.get("website_url") or "")
            or extract_domain(p.get("email") or "")
        )
        title = sanitize_string(p.get("title") or "", 120)
        name = sanitize_string(
            p.get("name")
            or " ".join(
                x for x in [p.get("first_name") or "", p.get("last_name") or ""] if x
            ),
            120,
        )
        company = sanitize_string(org.get("name") or p.get("organization_name") or "", 200)
        if not company and not name:
            continue
        website = org.get("website_url") or (f"https://{domain}" if domain else "")
        out.append(
            {
                "apollo_id": p.get("id") or "",
                "company_name": company or domain,
                "contact_name": name,
                "email": sanitize_email(p.get("email") or ""),
                "phone": "",
                "website": website,
                "domain": domain,
                "title": title,
                "linkedin": p.get("linkedin_url") or "",
                "location": sanitize_string(
                    ", ".join(
                        x
                        for x in [
                            p.get("city") or "",
                            p.get("state") or "",
                            p.get("country") or "",
                        ]
                        if x
                    ),
                    160,
                ),
                "industry": sanitize_string(
                    org.get("industry") or (org.get("industries") or [""])[0]
                    if isinstance(org.get("industries"), list)
                    else org.get("industry") or "",
                    120,
                ),
                "source_url": website or (p.get("linkedin_url") or ""),
                "website_status": "Active" if website else "No Website (Web Dev Prospect)",
                "raw_json": {"apollo_person": {"id": p.get("id"), "title": title, "has_email": p.get("has_email")}},
            }
        )
    return out


async def apollo_enrich_person(
    settings: Settings,
    *,
    person_id: str = "",
    first_name: str = "",
    last_name: str = "",
    name: str = "",
    domain: str = "",
    organization_name: str = "",
) -> dict[str, Any] | None:
    """Reveal verified work email for a decision-maker (uses Apollo credits)."""
    global _LAST_APOLLO_ERROR
    if not settings.apollo_api_key:
        _LAST_APOLLO_ERROR = "APOLLO_API_KEY missing"
        return None

    params: dict[str, Any] = {"reveal_personal_emails": "false"}
    body: dict[str, Any] = {}
    if person_id:
        body["id"] = person_id
    if name:
        body["name"] = name
    if first_name:
        body["first_name"] = first_name
    if last_name:
        body["last_name"] = last_name
    if domain:
        body["domain"] = domain
    if organization_name:
        body["organization_name"] = organization_name

    try:
        async with httpx.AsyncClient(timeout=35.0) as client:
            r = await client.post(
                "https://api.apollo.io/api/v1/people/match",
                headers=_headers(settings.apollo_api_key),
                params=params,
                json=body,
            )
            if r.status_code >= 400:
                _LAST_APOLLO_ERROR = f"apollo_match_{r.status_code}:{r.text[:160]}"
                return None
            person = (r.json() or {}).get("person") or {}
            email = sanitize_email(person.get("email") or "")
            if not email:
                # Some responses nest emails
                for item in person.get("contact_emails") or []:
                    email = sanitize_email((item or {}).get("email") or "")
                    if email:
                        break
            if not email:
                return None
            org = person.get("organization") or {}
            return {
                "email": email,
                "contact_name": sanitize_string(
                    person.get("name")
                    or " ".join(
                        x
                        for x in [person.get("first_name") or "", person.get("last_name") or ""]
                        if x
                    ),
                    120,
                ),
                "title": sanitize_string(person.get("title") or "", 120),
                "linkedin": person.get("linkedin_url") or "",
                "company_name": sanitize_string(org.get("name") or organization_name, 200),
                "website": org.get("website_url")
                or (f"https://{domain}" if domain else ""),
                "domain": extract_domain(org.get("primary_domain") or domain or ""),
                "score": 85.0,
                "source": "apollo_enrich",
            }
    except Exception as exc:  # noqa: BLE001
        _LAST_APOLLO_ERROR = str(exc)[:200]
        return None


async def discover_leads_with_apollo(
    prompt: str,
    settings: Settings,
    *,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """High-intent abroad owners/founders for development outreach."""
    keywords = (prompt or "").strip()
    # Bias keywords toward operating businesses that buy software/web work
    if keywords:
        keywords = f"{keywords} owner founder CEO"
    else:
        keywords = "manufacturing healthcare retail hospitality construction clinic"

    people = await apollo_people_search(
        settings,
        keywords=keywords,
        per_page=min(limit, 25),
    )
    leads: list[dict[str, Any]] = []
    for p in people[:limit]:
        email = p.get("email") or ""
        if not email and (p.get("apollo_id") or p.get("contact_name")):
            enriched = await apollo_enrich_person(
                settings,
                person_id=p.get("apollo_id") or "",
                name=p.get("contact_name") or "",
                domain=p.get("domain") or "",
                organization_name=p.get("company_name") or "",
            )
            if enriched and enriched.get("email"):
                p["email"] = enriched["email"]
                p["contact_name"] = enriched.get("contact_name") or p.get("contact_name")
                p["linkedin"] = enriched.get("linkedin") or p.get("linkedin")
                p["website"] = enriched.get("website") or p.get("website")
                p["email_confidence"] = 0.85
        if p.get("email") or p.get("website"):
            p["source_prompt"] = prompt
            leads.append(p)
        if len(leads) >= limit:
            break
    return leads
