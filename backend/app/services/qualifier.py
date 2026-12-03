from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

from app.services.utils import (
    extract_domain,
    is_blocked_outreach_domain,
    is_excluded_domain,
    looks_like_person_local,
    validate_genuine_email,
)


SERVICE_TAGS = {
    "web_development": [
        r"no website",
        r"without website",
        r"coming soon",
        r"under construction",
        r"parked domain",
        r"buy this domain",
        r"wix\.com",
        r"webs\.com",
        r"godaddy website builder",
    ],
    "web_redesign": [
        r"copyright\s*(?:©)?\s*(?:19|200[0-9]|201[0-5])",
        r"best viewed in internet explorer",
        r"macromedia",
        r"flash player",
        r"tables?\s+layout",
    ],
    "ai_automation": [
        r"manual process",
        r"spreadsheet",
        r"whatsapp only",
        r"excel",
        r"paper based",
        r"automate",
        r"looking for automation",
        r"ai agent",
    ],
    "crm_erp": [
        r"no crm",
        r"manage in excel",
        r"looking for crm",
        r"erp implementation",
        r"inventory management needed",
    ],
    "mobile_app": [
        r"mobile app needed",
        r"looking for app developer",
        r"no mobile app",
        r"field service",
    ],
    "custom_software": [
        r"request for proposal",
        r"\brfp\b",
        r"custom software",
        r"need a developer",
        r"need developer",
        r"hire (a )?developer",
        r"looking for (a )?web developer",
        r"website developer needed",
        r"hiring software",
        r"build an mvp",
        r"build (us |our |a )?website",
        r"need(s)? (a )?website (built|redesign|developer)",
    ],
}


@dataclass
class QualificationResult:
    need_score: int
    need_tags: list[str] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    industry: str = ""
    company_size_band: str = "smb"
    location: str = ""


def _site_health_points(website: str, website_status: str, html: str = "") -> tuple[int, list[str], list[str]]:
    points = 0
    tags: list[str] = []
    reasons: list[str] = []
    status = (website_status or "").lower()
    site = (website or "").strip()

    if not site or "no website" in status:
        points += 35
        tags.append("web_development")
        reasons.append("missing_or_no_website")
        return points, tags, reasons

    domain = extract_domain(site)
    if is_excluded_domain(domain):
        return 0, tags, ["excluded_domain"]

    if site.startswith("http://"):
        points += 10
        tags.append("web_redesign")
        reasons.append("no_https")

    lower_html = (html or "").lower()
    if "deprecated" in lower_html or "internet explorer" in lower_html:
        points += 15
        tags.append("web_redesign")
        reasons.append("outdated_frontend_signals")

    # Very short / thin sites often need rebuild
    if html and len(html) < 1500:
        points += 10
        tags.append("web_development")
        reasons.append("thin_website")

    return points, tags, reasons


def qualify_lead(
    lead: dict[str, Any],
    *,
    page_html: str = "",
    geo_priority: str = "global",
) -> QualificationResult:
    """
    Score whether this business likely needs our development services.
    Higher score = better outreach candidate. Email validity is separate.
    """
    tags: list[str] = []
    reasons: list[str] = []
    score = 0

    email = (lead.get("email") or "").strip().lower()
    domain = extract_domain(lead.get("website") or "") or (email.split("@")[-1] if "@" in email else "")
    if is_blocked_outreach_domain(domain) or (email and is_blocked_outreach_domain(email.split("@")[-1])):
        return QualificationResult(
            need_score=0,
            need_tags=[],
            reasons=["blocked_gov_org_edu_domain"],
            industry=lead.get("industry") or "",
            company_size_band=lead.get("company_size_band") or "smb",
            location=(lead.get("location") or lead.get("address") or "").strip(),
        )

    hp, ht, hr = _site_health_points(
        lead.get("website") or "",
        lead.get("website_status") or "",
        page_html,
    )
    score += hp
    tags.extend(ht)
    reasons.extend(hr)

    blob = " ".join(
        [
            str(lead.get("source_prompt") or ""),
            str(lead.get("company_name") or ""),
            str(lead.get("address") or ""),
            str(lead.get("raw_json") or ""),
            page_html[:8000],
        ]
    ).lower()

    for tag, patterns in SERVICE_TAGS.items():
        for pat in patterns:
            if re.search(pat, blob, re.I):
                if tag not in tags:
                    tags.append(tag)
                score += 12
                reasons.append(f"signal:{tag}:{pat}")
                break

    # Explicit buyer-intent keywords from scrape prompt / page
    if re.search(
        r"need(s|ing)? (a )?(web )?developer|hire (a )?developer|looking for (a )?developer|"
        r"website (build|built|redesign)|outdated website|no website",
        blob,
        re.I,
    ):
        score += 18
        if "web_development" not in tags:
            tags.append("web_development")
        reasons.append("buyer_intent_keyword")

    # Decision-maker contact present
    if (lead.get("contact_name") or "").strip():
        score += 8
        reasons.append("has_contact_name")

    # Person inbox on a company domain = much higher convertibility
    if email and validate_genuine_email(email):
        local = email.split("@")[0]
        if looks_like_person_local(local):
            score += 16
            reasons.append("person_owner_style_email")
        else:
            score += 4
            reasons.append("has_business_email")
    elif email:
        score -= 20
        reasons.append("low_value_or_role_email")

    # Phone-only India directory prospects still useful for web-dev outreach
    source = (lead.get("source_url") or "").lower()
    if any(d in source for d in ("justdial.com", "sulekha.com", "indiamart.com")):
        score += 10
        if "web_development" not in tags:
            tags.append("web_development")
        reasons.append("india_directory_prospect")

    # Abroad ICP boost (US / Israel / UK / UAE / CA / AU / EU)
    location = (lead.get("location") or lead.get("address") or "").strip()
    abroad = re.search(
        r"\b(usa|united states|israel|tel aviv|uk|united kingdom|london|uae|dubai|"
        r"canada|toronto|australia|sydney|germany|berlin|singapore|europe)\b",
        location,
        re.I,
    )
    india = re.search(
        r"\b(india|delhi|mumbai|gurgaon|bengaluru|bangalore|noida|pune)\b",
        location,
        re.I,
    )
    if geo_priority == "global":
        if abroad:
            score += 12
            reasons.append("abroad_icp_boost")
        elif india:
            score -= 25
            reasons.append("india_deprioritized_abroad_mode")
        else:
            score += 5
            reasons.append("global_priority_boost")
    else:
        if india:
            score += 5

    # Cap and normalize
    score = max(0, min(100, score))

    # If literally no need signals, keep score low even if contact exists
    if not tags and score < 40:
        reasons.append("insufficient_need_signals")

    industry = (lead.get("industry") or "").strip()
    if not industry and lead.get("source_prompt"):
        industry = str(lead["source_prompt"])[:80]

    return QualificationResult(
        need_score=score,
        need_tags=sorted(set(tags)),
        reasons=reasons[:20],
        industry=industry,
        company_size_band=lead.get("company_size_band") or "smb",
        location=location,
    )


def website_status_from_probe(ok: bool, final_url: str = "", error: str = "") -> str:
    if not ok:
        if error:
            return f"Unreachable ({error[:80]})"
        return "No Website (Web Dev Prospect)"
    host = urlparse(final_url).hostname or ""
    if not host:
        return "Active"
    return "Active"
