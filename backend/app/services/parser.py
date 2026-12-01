from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

from app.services.utils import (
    extract_domain,
    pick_best_person_email,
    sanitize_email,
    sanitize_string,
    validate_email_str,
)

EMAIL_RE = re.compile(
    r"(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})(?![A-Za-z0-9._%+-])"
)
PHONE_RE = re.compile(
    r"(?:\+?\d{1,3}[\s\-.]?)?(?:\(?\d{2,4}\)?[\s\-.]?)?\d{3,4}[\s\-.]?\d{3,4}"
)
SOCIAL_PATTERNS = {
    "linkedin": re.compile(r"https?://(?:www\.)?linkedin\.com/(?:in|company)/[^\s\"'<>]+", re.I),
    "twitter": re.compile(r"https?://(?:www\.)?(?:twitter|x)\.com/[^\s\"'<>]+", re.I),
    "instagram": re.compile(r"https?://(?:www\.)?instagram\.com/[^\s\"'<>]+", re.I),
    "facebook": re.compile(r"https?://(?:www\.)?facebook\.com/[^\s\"'<>]+", re.I),
}


def find_contact_page_urls(html: str, base_url: str, limit: int = 5) -> list[str]:
    soup = BeautifulSoup(html or "", "lxml")
    keywords = ("contact", "about", "team", "people", "leadership", "founders", "our-story", "get-in-touch")
    found: list[str] = []
    for a in soup.find_all("a", href=True):
        href = a["href"].strip()
        text = (a.get_text() or "").lower()
        href_l = href.lower()
        if any(k in href_l or k in text for k in keywords):
            full = urljoin(base_url, href)
            if full.startswith("http") and full not in found:
                found.append(full)
        if len(found) >= limit:
            break
    return found


def parse_html_deep(html: str, page_url: str = "") -> dict[str, Any]:
    soup = BeautifulSoup(html or "", "lxml")
    text = soup.get_text(" ", strip=True)

    emails: list[str] = []
    for a in soup.select('a[href^="mailto:"]'):
        mail = sanitize_email(a.get("href", "").replace("mailto:", "").split("?")[0])
        if mail and validate_email_str(mail):
            emails.append(mail)
    for match in EMAIL_RE.findall(html or ""):
        mail = sanitize_email(match)
        if mail and validate_email_str(mail):
            emails.append(mail)

    # JSON-LD emails
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.string or "")
        except Exception:
            continue
        blob = json.dumps(data)
        for match in EMAIL_RE.findall(blob):
            if validate_email_str(match):
                emails.append(match.lower())

    # de-dupe preserve order
    seen: set[str] = set()
    uniq_emails: list[str] = []
    for e in emails:
        if e not in seen:
            seen.add(e)
            uniq_emails.append(e)

    phones = []
    for m in PHONE_RE.findall(text):
        digits = "".join(c for c in m if c.isdigit())
        if 7 <= len(digits) <= 15:
            phones.append(m.strip())

    social: dict[str, str] = {k: "" for k in SOCIAL_PATTERNS}
    page_html = html or ""
    for key, pattern in SOCIAL_PATTERNS.items():
        m = pattern.search(page_html)
        if m:
            social[key] = m.group(0).rstrip(".,);")

    title = ""
    if soup.title and soup.title.string:
        title = sanitize_string(soup.title.string, 200)

    h1 = soup.find("h1")
    company_guess = sanitize_string(h1.get_text(" ", strip=True) if h1 else title, 200)
    if " | " in company_guess:
        company_guess = company_guess.split(" | ")[0].strip()
    if " - " in company_guess:
        company_guess = company_guess.split(" - ")[0].strip()

    contact_name = ""
    # Simple person-name heuristic near email mentions
    for email in uniq_emails[:3]:
        idx = text.lower().find(email)
        if idx > 0:
            window = text[max(0, idx - 80) : idx]
            m = re.search(r"([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\s*$", window)
            if m:
                contact_name = m.group(1)
                break

    website = page_url
    if page_url:
        parsed = urlparse(page_url)
        website = f"{parsed.scheme}://{parsed.netloc}"

    best_email = pick_best_person_email(uniq_emails)
    return {
        "company_name": company_guess,
        "contact_name": contact_name,
        "email": best_email,
        "emails": uniq_emails,
        "phone": phones[0] if phones else "",
        "phones": phones[:5],
        "website": website,
        "address": "",
        "domain": extract_domain(website),
        "social_media_links": social,
        "linkedin": social.get("linkedin", ""),
        "twitter": social.get("twitter", ""),
        "instagram": social.get("instagram", ""),
        "facebook": social.get("facebook", ""),
        "source_url": page_url,
    }
