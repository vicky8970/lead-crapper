import os
import csv
import json
import time
from dotenv import load_dotenv
from scrapegraphai.graphs import SmartScraperGraph
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build

load_dotenv()

API_KEY = os.getenv("OPENAI_API_KEY")
if not API_KEY:
    raise SystemExit("Missing OPENAI_API_KEY. Copy .env.example to .env and add your key.")

# --- Google Sheets Config --------------------------------------------------

GOOGLE_CLIENT_ID = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
GOOGLE_CLIENT_SECRET = (os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
GOOGLE_REFRESH_TOKEN = (os.getenv("GOOGLE_REFRESH_TOKEN") or "").strip()
GOOGLE_SPREADSHEET_ID = (os.getenv("GOOGLE_SPREADSHEET_ID") or "").strip()
GOOGLE_SHEET_NAME = (os.getenv("GOOGLE_SHEET_NAME", "leadResults") or "").strip()

# --- Config ---------------------------------------------------------------

GRAPH_CONFIG = {
    "llm": {
        "api_key": API_KEY,
        "model": "openai/gpt-4o-mini",  # cheap + good enough for extraction; use gpt-4o for tougher pages
    },
    "verbose": True,
    "headless": True,
}

# What "a lead" means for your use case — edit this prompt to fit your niche
PROMPT = (
    "Extract business lead information from this page. "
    "Return company_name, contact_name, email, phone, website, address, "
    "and any social media links (linkedin, twitter, instagram, facebook). "
    "If a field isn't present, leave it as an empty string."
)

URLS_FILE = "urls.txt"
OUTPUT_FILE = "output/leads.csv"
DELAY_BETWEEN_REQUESTS = 2  # seconds — be polite, avoid getting blocked

# ---------------------------------------------------------------------------


def get_google_sheets_service():
    if not (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN and GOOGLE_SPREADSHEET_ID):
        print("Google Sheets configuration missing in .env. Skipping Google Sheets auto-sync.")
        return None
    try:
        creds = Credentials(
            token=None,
            refresh_token=GOOGLE_REFRESH_TOKEN,
            client_id=GOOGLE_CLIENT_ID,
            client_secret=GOOGLE_CLIENT_SECRET,
            token_uri="https://oauth2.googleapis.com/token",
        )
        from google.auth.transport.requests import Request
        creds.refresh(Request())
        service = build("sheets", "v4", credentials=creds)
        print(f"Connected to Google Sheets API successfully.")
        return service
    except Exception as e:
        print(f"[WARNING] Google Sheets Auth Error: {e}")
        print("   -> Leads will still be saved locally to output/leads.csv.")
        print("   -> Please verify your GOOGLE_REFRESH_TOKEN, CLIENT_ID, and CLIENT_SECRET in .env.")
        return None


def init_google_sheet(service, fieldnames):
    if not service:
        return
    try:
        range_name = f"'{GOOGLE_SHEET_NAME}'!A1:Z1"
        result = service.spreadsheets().values().get(
            spreadsheetId=GOOGLE_SPREADSHEET_ID,
            range=range_name
        ).execute()
        rows = result.get('values', [])
        if not rows:
            service.spreadsheets().values().update(
                spreadsheetId=GOOGLE_SPREADSHEET_ID,
                range=f"'{GOOGLE_SHEET_NAME}'!A1",
                valueInputOption="USER_ENTERED",
                body={"values": [fieldnames]}
            ).execute()
            print(f"Initialized Google Sheet '{GOOGLE_SHEET_NAME}' with headers.")
    except Exception as e:
        print(f"Warning: Could not check/initialize Google Sheet headers: {e}")


def append_to_google_sheet(service, row_dict, fieldnames):
    if not service:
        return
    try:
        row_values = [str(row_dict.get(field, "")) for field in fieldnames]
        service.spreadsheets().values().append(
            spreadsheetId=GOOGLE_SPREADSHEET_ID,
            range=f"'{GOOGLE_SHEET_NAME}'!A1",
            valueInputOption="USER_ENTERED",
            insertDataOption="INSERT_ROWS",
            body={"values": [row_values]}
        ).execute()
        print(f"    -> Synced lead to Google Sheet '{GOOGLE_SHEET_NAME}'.")
    except Exception as e:
        print(f"    !! Google Sheet sync error: {e}")


def load_urls(path):
    if not os.path.exists(path):
        raise SystemExit(f"{path} not found. Create it and add one URL per line.")
    with open(path, "r", encoding="utf-8") as f:
        return [line.strip() for line in f if line.strip() and not line.startswith("#")]


def parse_html_deep(html, url):
    import json
    import re
    from bs4 import BeautifulSoup
    from urllib.parse import urlparse

    soup = BeautifulSoup(html, "html.parser")
    parsed_url = urlparse(url)
    domain_root = f"{parsed_url.scheme}://{parsed_url.netloc}"

    company_name = ""
    contact_name = ""
    email = ""
    phone = ""
    address = ""
    socials = {"linkedin": "", "twitter": "", "instagram": "", "facebook": ""}

    US_STATE_ABBRS = r"(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)"
    ADDRESS_REGEX = re.compile(
        rf"\b\d{{1,5}}\s+[\w\s.,#-]+,\s*(?:Suite|Ste|Floor|Fl|Building|Bldg|#)?\s*[\w\d-]*,\s*[\w\s]+,\s*{US_STATE_ABBRS}\s+\d{{5}}(?:-\d{{4}})?\b",
        re.IGNORECASE
    )
    SIMPLE_ADDRESS_REGEX = re.compile(
        rf"\b\d{{1,5}}\s+[\w\s.,#-]+,\s*[\w\s]+,\s*{US_STATE_ABBRS}\s+\d{{5}}\b",
        re.IGNORECASE
    )
    EMAIL_REGEX = re.compile(r'[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}')
    PHONE_REGEX = re.compile(r'\(?\b\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b')

    # 1. Parse JSON-LD Structured Data
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.string or "")
            items = data if isinstance(data, list) else [data]

            for item in items:
                if not isinstance(item, dict):
                    continue
                # Address
                addr_data = item.get("address")
                if isinstance(addr_data, dict):
                    street = addr_data.get("streetAddress", "")
                    city = addr_data.get("addressLocality", "")
                    region = addr_data.get("addressRegion", "")
                    postal = addr_data.get("postalCode", "")
                    parts = [p for p in [street, city, region, postal] if p]
                    if parts:
                        address = ", ".join(parts)
                elif isinstance(addr_data, str) and len(addr_data) > 5:
                    address = addr_data

                # Company Name
                if not company_name:
                    name_val = item.get("name") or item.get("legalName")
                    if name_val and isinstance(name_val, str):
                        company_name = name_val.strip()

                # Telephone / Email
                if not phone and item.get("telephone"):
                    phone = str(item.get("telephone")).strip()
                if not email and item.get("email"):
                    email = str(item.get("email")).strip()

                # Contact Name / Person
                if not contact_name:
                    founder = item.get("founder") or item.get("employee") or item.get("contactPoint")
                    if isinstance(founder, dict) and founder.get("name"):
                        contact_name = str(founder.get("name")).strip()
        except Exception:
            pass

    # 2. Company Name Extraction
    if not company_name or company_name.lower() in ["just a moment...", "403", "403 forbidden", "home", "contact us", "about us"]:
        og_site = soup.find("meta", property="og:site_name")
        if og_site and og_site.get("content"):
            company_name = og_site["content"].strip()
        elif soup.title and soup.title.string:
            title_text = soup.title.string.strip()
            clean_title = re.sub(r'(?i)(\||-|:)\s*(contact|about|home|cpa|inc|llc).*$', '', title_text).strip()
            company_name = clean_title if clean_title else title_text.split("-")[0].split("|")[0].strip()

    # 3. Email Extraction: mailto & regex
    if not email:
        mailto_links = soup.find_all("a", href=re.compile(r"^mailto:", re.IGNORECASE))
        for a in mailto_links:
            href_email = a["href"].replace("mailto:", "").split("?")[0].strip()
            if href_email and not href_email.endswith(('.png', '.jpg', '.svg')):
                email = href_email
                break
    if not email:
        page_text = soup.get_text(separator=" ")
        emails = list(set(EMAIL_REGEX.findall(page_text)))
        valid_emails = [e for e in emails if not e.endswith(('.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp')) and "wixpress" not in e and "example" not in e]
        if valid_emails:
            email = valid_emails[0]

    # 4. Phone Extraction: tel & regex
    if not phone:
        tel_links = soup.find_all("a", href=re.compile(r"^tel:", re.IGNORECASE))
        for a in tel_links:
            href_tel = a["href"].replace("tel:", "").strip()
            if href_tel:
                phone = href_tel
                break
    if not phone:
        page_text = soup.get_text(separator=" ")
        phones = list(set(PHONE_REGEX.findall(page_text)))
        if phones:
            phone = phones[0]

    # 5. Address Extraction: <address> tags & regex
    if not address:
        addr_tag = soup.find("address")
        if addr_tag:
            addr_text = " ".join(addr_tag.get_text(separator=" ").split())
            if len(addr_text) > 10:
                address = addr_text
    if not address:
        page_text = soup.get_text(separator=" ")
        matches = ADDRESS_REGEX.findall(page_text)
        if not matches:
            matches = SIMPLE_ADDRESS_REGEX.findall(page_text)
        if matches:
            address = " ".join(matches[0].split())

    # 6. Contact Name Extraction
    if not contact_name:
        author_meta = soup.find("meta", attrs={"name": "author"})
        if author_meta and author_meta.get("content"):
            contact_name = author_meta["content"].strip()
    if not contact_name:
        patterns = [
            r'(?i)(?:managing\s+partner|founder|president|ceo|owner|contact\s+person|cpa)\s*[:\-–]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})',
            r'(?i)([A-Z][a-z]+\s+[A-Z][a-z]+),\s*(?:CPA|P\.C\.|Managing Partner|Founder|President|CEO|Owner)',
            r'(?i)contact\s+([A-Z][a-z]+\s+[A-Z][a-z]+)\s+at'
        ]
        page_text = soup.get_text(separator=" ")
        for pat in patterns:
            match = re.search(pat, page_text)
            if match:
                candidate = match.group(1).strip()
                if len(candidate) > 3 and not any(kw in candidate.lower() for kw in ["about", "contact", "home", "services", "privacy", "terms"]):
                    contact_name = candidate
                    break

    # 7. Social Links
    for a in soup.find_all("a", href=True):
        href = a["href"]
        if "linkedin.com" in href and not socials["linkedin"] and not "share" in href:
            socials["linkedin"] = href
        elif ("twitter.com" in href or "x.com" in href) and not socials["twitter"] and not "intent" in href:
            socials["twitter"] = href
        elif "instagram.com" in href and not socials["instagram"]:
            socials["instagram"] = href
        elif "facebook.com" in href and not socials["facebook"] and not "sharer" in href:
            socials["facebook"] = href

    return {
        "company_name": company_name,
        "contact_name": contact_name,
        "email": email,
        "phone": phone,
        "website": domain_root,
        "address": address,
        "social_media_links": socials
    }


DELAY_BETWEEN_REQUESTS = 0.5


def scrape_url_with_page(page, url):
    import requests
    from bs4 import BeautifulSoup
    from urllib.parse import urljoin

    try:
        page.goto(url, wait_until="domcontentloaded", timeout=7000)
        page.wait_for_timeout(500)
        html = page.content()
        data = parse_html_deep(html, url)

        # If missing address, email, or phone, follow contact/about sublink
        if not (data["email"] and data["address"] and data["phone"]):
            soup = BeautifulSoup(html, "html.parser")
            sub_url = None
            for a in soup.find_all("a", href=True):
                text = a.get_text().lower()
                href = a["href"].lower()
                if ("contact" in text or "about" in text or "contact" in href or "about" in href) and not href.startswith("mailto"):
                    sub_url = urljoin(url, a["href"])
                    break
            if sub_url and sub_url != url:
                try:
                    page.goto(sub_url, wait_until="domcontentloaded", timeout=6000)
                    page.wait_for_timeout(500)
                    html2 = page.content()
                    sub_data = parse_html_deep(html2, sub_url)
                    for key in ["company_name", "contact_name", "email", "phone", "address"]:
                        if not data[key] and sub_data[key]:
                            data[key] = sub_data[key]
                    for key, val in sub_data["social_media_links"].items():
                        if not data["social_media_links"][key] and val:
                            data["social_media_links"][key] = val
                except Exception:
                    pass
        return data
    except Exception as e:
        try:
            headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
            resp = requests.get(url, headers=headers, timeout=5)
            return parse_html_deep(resp.text, url)
        except Exception:
            return {
                "company_name": "", "contact_name": "", "email": "", "phone": "",
                "website": url, "address": "", "social_media_links": {"linkedin":"","twitter":"","instagram":"","facebook":""}
            }


def main():
    from playwright.sync_api import sync_playwright

    urls = load_urls(URLS_FILE)
    os.makedirs("output", exist_ok=True)

    fieldnames = [
        "source_url", "company_name", "contact_name", "email", "phone",
        "website", "address", "linkedin", "twitter", "instagram", "facebook",
        "raw_json",
    ]

    gs_service = get_google_sheets_service()
    if gs_service:
        init_google_sheet(gs_service, fieldnames)

    write_header = not os.path.exists(OUTPUT_FILE)
    try:
        f = open(OUTPUT_FILE, "a", newline="", encoding="utf-8-sig")
        out_filepath = OUTPUT_FILE
    except PermissionError:
        out_filepath = "output/leads_latest.csv"
        write_header = not os.path.exists(out_filepath)
        f = open(out_filepath, "a", newline="", encoding="utf-8-sig")
        print(f"    (Note: {OUTPUT_FILE} is open in another app. Writing output to {out_filepath})")

    with f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        if write_header:
            writer.writeheader()

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
                viewport={"width": 1280, "height": 800},
                extra_http_headers={
                    "Accept-Language": "en-US,en;q=0.9",
                    "Upgrade-Insecure-Requests": "1"
                }
            )
            page = context.new_page()

            for i, url in enumerate(urls, 1):
                print(f"[{i}/{len(urls)}] Scraping {url} ...")
                try:
                    data = scrape_url_with_page(page, url)
                    row = flatten(data, url)
                    writer.writerow(row)
                    f.flush()
                    print(f"    -> Extracted ({row['company_name'] or 'Lead'}) | Email: {row['email'] or 'N/A'} | Phone: {row['phone'] or 'N/A'} | Address: {row['address'] or 'N/A'}")
                    if gs_service:
                        append_to_google_sheet(gs_service, row, fieldnames)
                except Exception as e:
                    print(f"    !! Failed on {url}: {e}")
                time.sleep(DELAY_BETWEEN_REQUESTS)

            browser.close()

    export_to_excel(out_filepath, "output/leads.xlsx")
    print(f"\nDone. All leads saved to {out_filepath} and output/leads.xlsx.")


if __name__ == "__main__":
    main()



