from __future__ import annotations

import re
from urllib.parse import urlparse

from email_validator import EmailNotValidError, validate_email

EXCLUDE_DOMAINS = {
    "linkedin.com", "facebook.com", "twitter.com", "x.com", "instagram.com",
    "wikipedia.org", "indeed.com", "glassdoor.com", "youtube.com", "upwork.com",
    "fiverr.com", "google.com", "yahoo.com", "bing.com", "duckduckgo.com",
    "github.com", "microsoft.com", "apple.com", "stackoverflow.com", "adobe.com",
    "amazon.com", "quora.com", "reddit.com", "medium.com", "whatsapp.com",
    "telegram.org", "discord.com", "slack.com", "zoom.us", "crunchbase.com",
    "signalhire.com", "rocketreach.co", "zoominfo.com", "lusha.com", "apollo.io",
    "hunter.io", "yelp.com", "yellowpages.com", "justdial.com", "sulekha.com",
    "indiamart.com", "wixpress.com", "shopify.com", "wordpress.com",
}

MEGA_ENTERPRISE_NAMES = {
    "netflix", "amazon", "apple", "microsoft", "google", "meta", "facebook",
    "tesla", "walmart", "target", "costco", "boeing", "jpmorgan",
}

ROLE_LOCAL_PARTS = {
    "info", "contact", "support", "sales", "hello", "admin", "office", "help",
    "service", "team", "hr", "careers", "jobs", "press", "media", "noreply",
    "no-reply", "donotreply", "marketing", "billing", "accounts", "webmaster",
    "postmaster", "abuse", "privacy", "legal", "enquiries", "enquiry", "mail",
    # Generic department / intake inboxes — low conversion for cold outreach
    "queries", "query", "rfq", "rfp", "quote", "quotes", "inquiry", "enquire",
    "booking", "bookings", "reservations", "reservation", "feedback", "desk",
    "customerservice", "customer.service", "customer_service", "custserv",
    "orders", "order", "procurement", "purchasing", "tenders", "bid", "bids",
    "reception", "frontdesk", "frontdesk", "officeadmin", "general", "hellohello",
    "ask", "askus", "connect", "outreach", "partners", "partnerships", "vendor",
    "vendors", "suppliers", "supply", "newsletter", "news", "subscribe",
    "unsubscribe", "notifications", "notify", "alerts", "system", "bot",
    "care", "servicedesk", "itsupport", "techsupport", "helpdesk",
    "customercare", "customer-care", "contributors", "contributor",
    "community", "hello", "hi", "hey", "noreply", "bounce",
}

# TLDs / public sectors that bounce often or never convert for SMB web-dev offers
BLOCKED_OUTREACH_TLDS = {
    "gov", "gov.uk", "gov.au", "gov.in", "gov.za", "govt", "mil", "edu",
    "ac.uk", "ac.in", "org", "org.uk", "org.au", "int",
}

BLOCKED_OUTREACH_DOMAINS = {
    "trade.gov", "state.gov", "nih.gov", "nasa.gov", "irs.gov", "usps.gov",
    "whitehouse.gov", "europa.eu", "un.org", "who.int", "worldbank.org",
}

PLACEHOLDER_LOCAL = {
    "username", "user", "yourname", "name", "john.doe", "johndoe", "janedoe",
    "jane.doe", "dummy", "sample", "test", "testing", "example", "demo",
    "placeholder", "email", "fake", "temp", "admin", "root", "firstname",
    "lastname", "first.last", "n/a", "na",
}

PLACEHOLDER_DOMAINS = {
    "example.com", "example.org", "example.net", "website.com", "domain.com",
    "mysite.com", "company.com", "test.com", "localhost", "placeholder.com",
    "email.com", "mail.com", "sentry.io", "wixpress.com",
}

DISPOSABLE_DOMAINS = {
    "mailinator.com", "guerrillamail.com", "tempmail.com", "10minutemail.com",
    "yopmail.com", "trashmail.com", "getnada.com", "sharklasers.com",
}


def sanitize_string(value: str | None, max_len: int = 300) -> str:
    if not value:
        return ""
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(value)).strip()
    return cleaned[:max_len]


def sanitize_email(value: str | None) -> str:
    """Strip HTML/JSON escapes that produce garbage like u003esupport@…"""
    if not value:
        return ""
    e = str(value).strip()
    # Common scrape/JSON corruptions of < >
    replacements = (
        ("\\u003e", ""),
        ("\\u003c", ""),
        ("u003e", ""),
        ("u003c", ""),
        ("&gt;", ""),
        ("&lt;", ""),
        ("&#62;", ""),
        ("&#60;", ""),
        (">", ""),
        ("<", ""),
        ('"', ""),
        ("'", ""),
    )
    for old, new in replacements:
        e = e.replace(old, new)
    e = e.strip().lower()
    # Keep only the first plausible email token
    m = re.search(r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}", e)
    return m.group(0) if m else ""


def extract_domain(url_or_host: str) -> str:
    if not url_or_host:
        return ""
    text = url_or_host.strip().lower()
    if "://" not in text:
        text = "http://" + text
    try:
        host = urlparse(text).hostname or ""
    except Exception:
        return ""
    return host[4:] if host.startswith("www.") else host


def is_excluded_domain(domain: str) -> bool:
    if not domain:
        return False
    d = domain.lower().strip().removeprefix("www.")
    for ex in EXCLUDE_DOMAINS:
        if d == ex or d.endswith("." + ex):
            return True
    return False


def is_junk_company_name(name: str) -> bool:
    if not name or len(name.strip()) < 2:
        return True
    n = name.strip().lower()
    junk = {
        "unknown", "n/a", "na", "null", "none", "company", "business",
        "website", "home", "index", "untitled", "test", "sample",
    }
    if n in junk:
        return True
    if any(m in n for m in MEGA_ENTERPRISE_NAMES) and len(n.split()) <= 3:
        # soft filter — mega names alone
        if n in MEGA_ENTERPRISE_NAMES:
            return True
    return False


def validate_email_str(email: str) -> bool:
    try:
        validate_email(email, check_deliverability=False)
        return True
    except EmailNotValidError:
        return False


def is_blocked_outreach_domain(domain: str) -> bool:
    """Reject government / nonprofit / education domains that bounce or never convert."""
    d = (domain or "").lower().strip().removeprefix("www.")
    if not d:
        return False
    if d in BLOCKED_OUTREACH_DOMAINS:
        return True
    for blocked in BLOCKED_OUTREACH_DOMAINS:
        if d == blocked or d.endswith("." + blocked):
            return True
    # Match TLD suffixes: example.gov, agency.gov.uk, charity.org
    parts = d.split(".")
    if len(parts) >= 2:
        tld = parts[-1]
        dual = ".".join(parts[-2:])
        if tld in BLOCKED_OUTREACH_TLDS or dual in BLOCKED_OUTREACH_TLDS:
            return True
    return False


def is_role_or_department_inbox(local: str, domain: str = "") -> bool:
    lp = (local or "").lower().strip()
    if not lp:
        return True
    if lp in ROLE_LOCAL_PARTS:
        return True
    if lp.startswith("noreply") or lp.startswith("no-reply") or lp.startswith("do-not"):
        return True
    # compound role locals: sales.team, info.desk, support-team, customercare
    base = re.split(r"[._+-]", lp)[0]
    if base in ROLE_LOCAL_PARTS:
        return True
    if "support" in lp or "customer" in lp or lp.endswith("care"):
        return True
    if any(
        lp.startswith(p + ".") or lp.startswith(p + "_") or lp.startswith(p + "-")
        for p in (
            "info", "support", "sales", "contact", "admin", "help", "query",
            "queries", "rfq", "contributor", "contributors",
        )
    ):
        return True
    return False


def looks_like_person_local(local: str) -> bool:
    """Heuristic: first/last style locals used by owners and decision makers."""
    lp = (local or "").lower().strip()
    if not lp or is_role_or_department_inbox(lp):
        return False
    if re.fullmatch(r"[a-z]{2,20}", lp):
        return True  # jane@, mike@
    if re.fullmatch(r"[a-z]{2,20}[._-][a-z]{2,20}", lp):
        return True  # jane.doe@, john_smith@
    if re.fullmatch(r"[a-z]\.[a-z]{2,20}", lp) or re.fullmatch(r"[a-z]{2,20}\.[a-z]", lp):
        return True  # j.doe@ / doe.j@
    if re.fullmatch(r"[a-z]{2,15}\d{0,3}", lp) and not re.search(r"(test|admin|info|sales)", lp):
        return True
    return False


def email_person_score(email: str) -> int:
    """Higher = better outreach target (person at a commercial company)."""
    e = sanitize_email(email)
    if not e or "@" not in e or not validate_email_str(e):
        return 0
    local, _, domain = e.partition("@")
    if is_blocked_outreach_domain(domain) or is_excluded_domain(domain):
        return 0
    if domain in PLACEHOLDER_DOMAINS or domain in DISPOSABLE_DOMAINS:
        return 0
    if is_role_or_department_inbox(local, domain):
        return 0
    if looks_like_fake_email(e):
        return 0
    score = 40
    if looks_like_person_local(local):
        score += 40
    # Prefer company domains over free webmail for B2B convertibility
    free = {"gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "aol.com", "proton.me", "protonmail.com"}
    if domain in free:
        score += 5 if looks_like_person_local(local) else 0
    else:
        score += 20
    if re.search(r"(ceo|founder|owner|director|partner)", local):
        score += 10
    return score


def pick_best_person_email(emails: list[str]) -> str:
    best = ""
    best_score = 0
    for raw in emails or []:
        e = (raw or "").strip().lower()
        s = email_person_score(e)
        if s > best_score:
            best_score = s
            best = e
    return best if best_score >= 40 else ""


def is_fake_or_generic_contact_name(contact: str, company: str = "") -> bool:
    if not contact or len(contact.strip()) < 2:
        return True
    name = contact.strip()
    lower = name.lower()
    generics = {
        "owner", "executive", "ceo", "founder", "manager", "director",
        "contact", "admin", "team", "support", "sales", "info", "there",
        "decision maker", "business owner", "proprietor",
    }
    if lower in generics:
        return True
    if company and lower == company.strip().lower():
        return True
    if re.search(r"\d", name):
        return True
    # Require at least a plausible person-like token
    if " " not in name and lower.endswith((" owner", " executive")):
        return True
    if any(g in lower for g in (" owner", " executive", " founder")) and " " not in name.strip():
        return True
    # Reject "Company Owner" patterns
    if re.search(r"\b(owner|executive|ceo|founder|manager)\b", lower) and company:
        comp = company.lower()
        if comp and comp in lower:
            return True
    return False


def validate_linkedin_profile_url(url: str) -> bool:
    if not url:
        return False
    if "linkedin.com/404" in url.lower():
        return False
    m = re.search(r"linkedin\.com/in/([A-Za-z0-9_-]{3,100})", url, re.I)
    if not m:
        return False
    slug = m.group(1).lower()
    if slug in {"in", "pub", "dir", "404", "unavailable", "company"}:
        return False
    return True


def normalize_linkedin_url(url: str) -> str:
    if not validate_linkedin_profile_url(url):
        return ""
    m = re.search(r"(https?://(?:www\.)?linkedin\.com/in/[A-Za-z0-9_-]+)", url, re.I)
    return m.group(1) if m else ""


def validate_genuine_phone(phone: str | None) -> bool:
    if not phone:
        return False
    digits = "".join(c for c in phone if c.isdigit())
    if not (7 <= len(digits) <= 15):
        return False
    # Reject Hollywood/placeholder numbers
    if re.search(r"555[-.\s]?0\d{2}", phone) or "555012" in digits or "555555" in digits:
        return False
    if digits.endswith("5551212") or digits[-7:] == "5550100":
        return False
    return True


def looks_like_fake_email(email: str) -> bool:
    e = sanitize_email(email)
    if not e or "@" not in e:
        return True
    local, _, domain = e.partition("@")
    fake_local = {
        "test", "testing", "fake", "sample", "example", "noreply", "no-reply",
        "donotreply", "user", "username", "email", "mail", "abc", "xyz",
        "asdf", "qwerty", "admin", "root", "info", "contact", "sales", "support",
        "johndoe", "janedoe", "firstname", "lastname",
    }
    if local in fake_local or local in PLACEHOLDER_LOCAL:
        return True
    if re.search(r"(test|fake|sample|example|noreply|placeholder|johndoe|janedoe)", local):
        return True
    if domain in PLACEHOLDER_DOMAINS or domain in DISPOSABLE_DOMAINS:
        return True
    if domain.endswith(".invalid") or domain.endswith(".example"):
        return True
    return False


def validate_genuine_email(email: str) -> bool:
    email = sanitize_email(email)
    if not email or not validate_email_str(email):
        return False
    local, _, domain = email.partition("@")
    if not local or not domain:
        return False
    if local in PLACEHOLDER_LOCAL or domain in PLACEHOLDER_DOMAINS:
        return False
    if domain in DISPOSABLE_DOMAINS:
        return False
    if is_blocked_outreach_domain(domain):
        return False
    if is_role_or_department_inbox(local, domain):
        return False
    if is_excluded_domain(domain):
        return False
    if looks_like_fake_email(email):
        return False
    # Must look like a real person inbox (not rfq@ / queries@ / info@)
    if email_person_score(email) < 40:
        return False
    return True


def is_strict_genuine_lead(row: dict) -> bool:
    company = (row.get("company_name") or "").strip()
    email = (row.get("email") or "").strip()
    contact = (row.get("contact_name") or "").strip()
    linkedin = (row.get("linkedin") or "").strip()
    source_url = row.get("source_url") or ""
    website = row.get("website") or ""

    if not company or is_junk_company_name(company):
        return False
    if not email or not validate_genuine_email(email):
        return False
    if not contact or is_fake_or_generic_contact_name(contact, company):
        return False

    effective_li = linkedin or (source_url if "linkedin.com/in/" in source_url else "")
    if effective_li and "linkedin.com/in/" in effective_li and not validate_linkedin_profile_url(effective_li):
        if "linkedin.com/in/" in source_url:
            return False

    has_phone = validate_genuine_phone(row.get("phone"))
    has_website = bool(website.startswith("http") and not is_excluded_domain(extract_domain(website)))
    has_li = validate_linkedin_profile_url(effective_li)
    if not (has_phone or has_website or has_li):
        return False

    local = email.split("@")[0].lower()
    local_clean = re.sub(r"[^a-z0-9]", "", local)
    comp_clean = re.sub(r"[^a-z0-9]", "", company.lower())
    if len(comp_clean) >= 3 and local_clean == comp_clean:
        return False

    src_domain = extract_domain(source_url)
    web_domain = extract_domain(website)
    is_li_source = "linkedin.com/in/" in source_url or src_domain == "linkedin.com"
    is_dir = any(x in source_url for x in ("justdial.com", "sulekha.com", "indiamart.com"))
    if not is_li_source and not is_dir and is_excluded_domain(src_domain):
        return False
    if web_domain and web_domain != "linkedin.com" and not is_dir and is_excluded_domain(web_domain):
        return False
    return True


def is_valid_india_directory_lead(row: dict) -> bool:
    company = (row.get("company_name") or "").strip()
    phone = (row.get("phone") or "").strip()
    email = (row.get("email") or "").strip()
    if not company or is_junk_company_name(company):
        return False
    has_phone = validate_genuine_phone(phone)
    has_email = bool(email and validate_genuine_email(email))
    if not has_phone and not has_email:
        return False
    if has_email:
        local, _, domain = email.lower().partition("@")
        if is_role_or_department_inbox(local, domain):
            return False
    return True
