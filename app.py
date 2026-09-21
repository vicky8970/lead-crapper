import os
import csv
import json
import time
import asyncio
from contextlib import asynccontextmanager
from urllib.parse import urlparse, urljoin
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, StreamingResponse, FileResponse, JSONResponse
from fastapi.templating import Jinja2Templates
from dotenv import load_dotenv
from duckduckgo_search import DDGS
from bs4 import BeautifulSoup
import re
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
import email_agent

load_dotenv()


@asynccontextmanager
async def lifespan(app):
    """Start email agent and autonomous scraper background tasks on server startup."""
    # Initialize email tables in D1
    email_agent.init_email_tables()

    # Start background tasks
    sender_task = asyncio.create_task(email_agent.email_sender_loop())
    monitor_task = asyncio.create_task(email_agent.reply_monitor_loop())
    auto_scraper_task = asyncio.create_task(daily_scraper_loop())

    yield

    # Cleanup on shutdown
    sender_task.cancel()
    monitor_task.cancel()
    auto_scraper_task.cancel()
    for t in [sender_task, monitor_task, auto_scraper_task]:
        try:
            await t
        except asyncio.CancelledError:
            pass


app = FastAPI(title="Software Lead Scraper API", lifespan=lifespan)
templates = Jinja2Templates(directory="templates")

OUTPUT_CSV = "output/leads.csv"
OUTPUT_XLSX = "output/leads.xlsx"

FIELDNAMES = [
    "source_url", "company_name", "contact_name", "email", "phone",
    "website", "address", "linkedin", "twitter", "instagram", "facebook",
    "raw_json",
]

def ensure_output_dirs():
    os.makedirs("output", exist_ok=True)

EXCLUDE_DOMAINS = {
    "yelp.com", "yellowpages.com", "clutch.co", "linkedin.com", "facebook.com",
    "twitter.com", "x.com", "instagram.com", "wikipedia.org", "mapquest.com",
    "bbb.org", "indeed.com", "glassdoor.com", "youtube.com", "upwork.com",
    "fiverr.com", "google.com", "yahoo.com", "bing.com", "duckduckgo.com",
    "goodfirms.co", "expertise.com", "thumbtack.com", "bark.com", "superpages.com",
    "manta.com", "zoominfo.com", "manifest.com", "techbehemoths.com", "topdevelopers.co",
    "f6s.com", "itprofiles.com", "themanifest.com", "designrush.com", "appfutura.com",
    "selectedfirms.co", "topsoftwarecompanies.co", "g2.com", "capterra.com",
    "trustpilot.com", "crunchbase.com", "pitchbook.com", "ambitionbox.com",
    "tracxn.com", "easyleadz.com", "edvido.com", "indiamart.com", "ensun.io",
    "tradeindia.com", "justdial.com", "sulekha.com", "quora.com", "reddit.com",
    "medium.com", "dev.to", "github.com", "dnb.com", "glassdoor.co.in"
}

LISTICLE_INVALID_PATTERNS = [
    r'(?i)\btop\s+\d+', r'(?i)\bbest\s+\d+', r'(?i)\blist\s+of\b', r'(?i)\breport\b',
    r'(?i)\breviews?\b', r'(?i)\brankings?\b', r'(?i)\bchecking\s+your\b', r'(?i)\bjust\s+a\s+moment\b',
    r'(?i)\b403\b', r'(?i)\bforbidden\b', r'(?i)\bcompanies\s+in\b', r'(?i)\bfirms\s+in\b',
    r'(?i)\bagencies\s+in\b', r'(?i)\bexcellence\b', r'(?i)\bdirectory\b'
]


def is_junk_company_name(name):
    if not name or len(name) < 3 or len(name) > 65:
        return True
    for pat in LISTICLE_INVALID_PATTERNS:
        if re.search(pat, name):
            return True
    return False


def clean_company_name(raw_title, url, json_ld_name=""):
    if json_ld_name and not is_junk_company_name(json_ld_name):
        return json_ld_name.strip()

    if raw_title:
        clean = re.sub(r'(?i)(\||-|:)\s*(contact|about|home|software|website|services|official|pvt|ltd|inc|llc|india|delhi|usa|uk).*$', '', raw_title).strip()
        clean = re.sub(r'(?i)\s*-\s*(Software|Web|Mobile).*$', '', clean).strip()
        if not is_junk_company_name(clean):
            return clean

    domain = urlparse(url).netloc.replace("www.", "")
    parts = domain.split(".")
    base = parts[0].replace("-", " ").title()
    return base + " Technologies" if len(base) > 2 else domain


def parse_html_deep(html, url):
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
        rf"\b\d{{1,5}}\s+[\w\s.,#-]+,\s*(?:Suite|Ste|Floor|Fl|Building|Bldg|#)?\s*[\w\d-]*,\s*[\w\s]+(?:,\s*{US_STATE_ABBRS})?\s+\d{{5}}(?:-\d{{4}})?\b",
        re.IGNORECASE
    )
    EMAIL_REGEX = re.compile(r'[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}')
    PHONE_REGEX = re.compile(r'\(?\+?\b\d{1,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,5}\b')

    json_ld_name = ""
    # 1. JSON-LD Parsing
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.string or "")
            items = data if isinstance(data, list) else [data]
            for item in items:
                if not isinstance(item, dict):
                    continue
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

                if not json_ld_name:
                    name_val = item.get("name") or item.get("legalName")
                    if name_val and isinstance(name_val, str):
                        json_ld_name = name_val.strip()

                if not phone and item.get("telephone"):
                    phone = str(item.get("telephone")).strip()
                if not email and item.get("email"):
                    email = str(item.get("email")).strip()

                if not contact_name:
                    founder = item.get("founder") or item.get("employee") or item.get("contactPoint")
                    if isinstance(founder, dict) and founder.get("name"):
                        contact_name = str(founder.get("name")).strip()
        except Exception:
            pass

    # 2. Company Name
    raw_title = soup.title.string.strip() if soup.title and soup.title.string else ""
    og_site = soup.find("meta", property="og:site_name")
    if og_site and og_site.get("content") and not is_junk_company_name(og_site["content"]):
        company_name = og_site["content"].strip()
    else:
        company_name = clean_company_name(raw_title, url, json_ld_name)

    # 3. Emails
    if not email:
        mailto_links = soup.find_all("a", href=re.compile(r"^mailto:", re.IGNORECASE))
        for a in mailto_links:
            href_email = a["href"].replace("mailto:", "").split("?")[0].strip()
            if href_email and not href_email.endswith(('.png', '.jpg', '.svg', '.jpeg')):
                email = href_email
                break
    if not email:
        page_text = soup.get_text(separator=" ")
        emails = list(set(EMAIL_REGEX.findall(page_text)))
        valid_emails = [e for e in emails if not e.endswith(('.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp')) and "wixpress" not in e and "example" not in e and "domain" not in e]
        if valid_emails:
            email = valid_emails[0]

    # 4. Phones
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

    # 5. Address
    if not address:
        addr_tag = soup.find("address")
        if addr_tag:
            addr_text = " ".join(addr_tag.get_text(separator=" ").split())
            if len(addr_text) > 10:
                address = addr_text
    if not address:
        page_text = soup.get_text(separator=" ")
        matches = ADDRESS_REGEX.findall(page_text)
        if matches:
            address = " ".join(matches[0].split())

    # 6. Contact Person
    if not contact_name:
        author_meta = soup.find("meta", attrs={"name": "author"})
        if author_meta and author_meta.get("content"):
            contact_name = author_meta["content"].strip()
    if not contact_name:
        patterns = [
            r'(?i)(?:founder|ceo|cto|director|managing\s+director|owner|contact\s+person)\s*[:\-–]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})',
            r'(?i)([A-Z][a-z]+\s+[A-Z][a-z]+),\s*(?:Founder|CEO|CTO|Managing Director|Owner)',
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



CLOUDFLARE_ACCOUNT_ID = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
CLOUDFLARE_D1_DATABASE_ID = (os.getenv("CLOUDFLARE_D1_DATABASE_ID") or os.getenv("CLOUDFLARE_DATABASE_ID") or "").strip()
CLOUDFLARE_API_TOKEN = (os.getenv("CLOUDFLARE_API_TOKEN") or os.getenv("CLOUDFLARE_D1_TOKEN") or "").strip()


def init_cloudflare_d1_table():
    if not (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN):
        return
    url = f"https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/d1/database/{CLOUDFLARE_D1_DATABASE_ID}/query"
    headers = {
        "Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}",
        "Content-Type": "application/json"
    }
    sql = """
    CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_url TEXT,
        company_name TEXT,
        contact_name TEXT,
        email TEXT UNIQUE,
        phone TEXT,
        website TEXT UNIQUE,
        address TEXT,
        linkedin TEXT,
        twitter TEXT,
        instagram TEXT,
        facebook TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    """
    try:
        import requests
        resp = requests.post(url, headers=headers, json={"sql": sql}, timeout=8)
        if resp.status_code == 200:
            print("[Cloudflare D1] Database table 'leads' verified & ready.")
    except Exception as e:
        print(f"[Cloudflare D1 Init Exception] {e}")


init_cloudflare_d1_table()

SEEN_DOMAINS = set()
SEEN_EMAILS = set()



def load_existing_dedup_records():
    ensure_output_dirs()
    if os.path.exists(OUTPUT_CSV):
        try:
            with open(OUTPUT_CSV, "r", encoding="utf-8-sig") as f:
                reader = csv.DictReader(f)
                for r in reader:
                    web = r.get("website", "").lower().strip()
                    email = r.get("email", "").lower().strip()
                    if web:
                        dom = urlparse(web).netloc.replace("www.", "")
                        SEEN_DOMAINS.add(dom)
                    if email:
                        SEEN_EMAILS.add(email)
        except Exception:
            pass


load_existing_dedup_records()


def is_duplicate_lead(row):
    web = row.get("website", "").lower().strip()
    email = row.get("email", "").lower().strip()
    dom = urlparse(web).netloc.replace("www.", "") if web else ""

    if dom and dom in SEEN_DOMAINS:
        return True
    if email and email in SEEN_EMAILS:
        return True
    return False


def register_seen_lead(row):
    web = row.get("website", "").lower().strip()
    email = row.get("email", "").lower().strip()
    if web:
        dom = urlparse(web).netloc.replace("www.", "")
        SEEN_DOMAINS.add(dom)
    if email:
        SEEN_EMAILS.add(email)


def sync_to_cloudflare_d1(row):
    if not (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN):
        return
    url = f"https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/d1/database/{CLOUDFLARE_D1_DATABASE_ID}/query"
    headers = {
        "Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}",
        "Content-Type": "application/json"
    }
    sql = """
    INSERT OR IGNORE INTO leads 
    (source_url, company_name, contact_name, email, phone, website, address, linkedin, twitter, instagram, facebook)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """
    params = [
        row.get("source_url", ""), row.get("company_name", ""), row.get("contact_name", ""),
        row.get("email", ""), row.get("phone", ""), row.get("website", ""),
        row.get("address", ""), row.get("linkedin", ""), row.get("twitter", ""),
        row.get("instagram", ""), row.get("facebook", "")
    ]
    try:
        import requests
        resp = requests.post(url, headers=headers, json={"sql": sql, "params": params}, timeout=5)
        if resp.status_code == 200:
            print(f"[Cloudflare D1] Synced lead: {row.get('company_name')}")
        else:
            print(f"[Cloudflare D1 Notice] {resp.status_code}: {resp.text}")
    except Exception as e:
        print(f"[Cloudflare D1 Sync Exception] {e}")


def save_row_to_files(row):
    ensure_output_dirs()
    register_seen_lead(row)

    write_csv_header = not os.path.exists(OUTPUT_CSV)
    try:
        with open(OUTPUT_CSV, "a", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, fieldnames=FIELDNAMES)
            if write_csv_header:
                writer.writeheader()
            writer.writerow(row)
    except Exception as e:
        print(f"CSV Save Exception: {e}")

    generate_excel_export()
    sync_to_cloudflare_d1(row)



def generate_excel_export():
    if not os.path.exists(OUTPUT_CSV):
        return
    try:
        header_mapping = [
            ("company_name", "Company Name"),
            ("contact_name", "Contact Name"),
            ("email", "Email"),
            ("phone", "Phone Number"),
            ("website", "Website"),
            ("address", "Address"),
            ("linkedin", "LinkedIn"),
            ("twitter", "Twitter / X"),
            ("instagram", "Instagram"),
            ("facebook", "Facebook"),
            ("source_url", "Source Page URL"),
        ]

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Scraped Leads"
        ws.views.sheetView[0].showGridLines = True

        header_fill = PatternFill(start_color="1F4E78", end_color="1F4E78", fill_type="solid")
        header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        alt_row_fill = PatternFill(start_color="F2F5F9", end_color="F2F5F9", fill_type="solid")
        regular_font = Font(name="Calibri", size=10)
        link_font = Font(name="Calibri", size=10, color="0563C1", underline="single")

        thin_border = Border(
            left=Side(style='thin', color='D9D9D9'), right=Side(style='thin', color='D9D9D9'),
            top=Side(style='thin', color='D9D9D9'), bottom=Side(style='thin', color='D9D9D9')
        )

        headers = [label for _, label in header_mapping]
        keys = [key for key, _ in header_mapping]

        ws.row_dimensions[1].height = 26
        for col_num, header_title in enumerate(headers, 1):
            cell = ws.cell(row=1, column=col_num, value=header_title)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center")
            cell.border = thin_border

        with open(OUTPUT_CSV, "r", encoding="utf-8-sig", errors="replace") as f:
            reader = csv.DictReader(f)
            row_idx = 2
            for row_data in reader:
                ws.row_dimensions[row_idx].height = 20
                is_even = (row_idx % 2 == 0)
                fill_to_use = alt_row_fill if is_even else PatternFill(fill_type=None)

                for col_idx, key in enumerate(keys, 1):
                    val = (row_data.get(key) or "").strip()
                    cell = ws.cell(row=row_idx, column=col_idx)
                    cell.border = thin_border
                    cell.fill = fill_to_use

                    if key == "phone":
                        cell.number_format = "@"
                        cell.value = str(val) if val else ""
                        cell.font = regular_font
                        cell.alignment = Alignment(horizontal="center", vertical="center")
                    elif key in ["website", "linkedin", "twitter", "instagram", "facebook", "source_url"] and val.startswith("http"):
                        cell.value = val
                        cell.hyperlink = val
                        cell.font = link_font
                        cell.alignment = Alignment(horizontal="left", vertical="center")
                    else:
                        cell.value = val
                        cell.font = regular_font
                        cell.alignment = Alignment(horizontal="left", vertical="center")
                row_idx += 1

        for col in ws.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val_str = str(cell.value or "")
                if len(val_str) > max_len:
                    max_len = len(val_str)
            adjusted_width = max(max_len + 4, 14)
            if adjusted_width > 55:
                adjusted_width = 55
            ws.column_dimensions[col_letter].width = adjusted_width

        try:
            wb.save(OUTPUT_XLSX)
        except PermissionError:
            wb.save("output/leads_export.xlsx")
    except Exception as e:
        print(f"Excel Export Exception: {e}")



@app.get("/", response_class=HTMLResponse)
async def serve_dashboard():
    return FileResponse("templates/index.html")



@app.get("/api/download/csv")
async def download_csv():
    ensure_output_dirs()
    if os.path.exists(OUTPUT_CSV):
        return FileResponse(OUTPUT_CSV, filename="leads.csv", media_type="text/csv")
    return {"error": "No leads CSV generated yet"}


@app.get("/api/clear")
async def clear_data():
    import glob
    removed = []
    failed = []
    for f in glob.glob("output/*"):
        try:
            os.remove(f)
            removed.append(os.path.basename(f))
        except Exception as e:
            failed.append(os.path.basename(f))
    return {"status": "success", "removed": removed, "failed": failed}

EMAIL_REGEX_STRICT = re.compile(r'^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$')

def is_strict_genuine_lead(row):
    comp_name = (row.get("company_name") or "").strip()
    email = (row.get("email") or "").strip()
    phone = (row.get("phone") or "").strip()

    # 1. Company Name must be valid and non-junk
    if not comp_name or is_junk_company_name(comp_name) or len(comp_name) < 3:
        return False

    # 2. Email must be present and match valid pattern
    if not email or not EMAIL_REGEX_STRICT.match(email):
        return False

    # 3. Phone must be present and have at least 6 digits
    digits_only = re.sub(r'\D', '', phone)
    if not phone or len(digits_only) < 6:
        return False

    return True


def is_valid_lead(row):
    return is_strict_genuine_lead(row)


TARGET_ROTATION_CITIES = [
    {"city": "New York", "country": "USA"},
    {"city": "London", "country": "UK"},
    {"city": "Toronto", "country": "Canada"},
    {"city": "Sydney", "country": "Australia"},
    {"city": "Dubai", "country": "UAE"},
    {"city": "Berlin", "country": "Germany"},
    {"city": "Singapore", "country": "Singapore"},
    {"city": "Mumbai", "country": "India"},
    {"city": "Chicago", "country": "USA"},
    {"city": "Austin", "country": "USA"}
]
rotation_index = 0

AUTO_SCRAPE_ENABLED = True
AUTO_SCRAPE_RUNNING = False
AUTO_SCRAPE_STATUS = {
    "status": "idle",
    "enabled": True,
    "last_run": None,
    "last_run_timestamp": 0,
    "next_run": "Scheduled for daily run",
    "today_collected": 0,
    "target_goal": 100,
    "current_city": "New York, USA",
    "last_log": "Autonomous Daily Scraper Engine Ready"
}


async def run_autonomous_scrape_job():
    global AUTO_SCRAPE_RUNNING, rotation_index, AUTO_SCRAPE_STATUS
    if AUTO_SCRAPE_RUNNING:
        return
    AUTO_SCRAPE_RUNNING = True
    AUTO_SCRAPE_STATUS["status"] = "running"
    
    city_info = TARGET_ROTATION_CITIES[rotation_index % len(TARGET_ROTATION_CITIES)]
    rotation_index = (rotation_index + 1) % len(TARGET_ROTATION_CITIES)
    
    city = city_info["city"]
    country = city_info["country"]
    AUTO_SCRAPE_STATUS["current_city"] = f"{city}, {country}"
    AUTO_SCRAPE_STATUS["today_collected"] = 0
    AUTO_SCRAPE_STATUS["last_log"] = f"Starting auto-scrape job for {city}, {country}..."
    print(f"[Auto Scraper] Starting daily job for {city}, {country}")
    
    try:
        urls = fetch_search_urls_multi(city, country, "Software & Web Development Companies", max_urls=180)
        AUTO_SCRAPE_STATUS["last_log"] = f"Discovered {len(urls)} target company domain URLs for {city}."
        
        valid_lead_count = 0
        from playwright.async_api import async_playwright
        
        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=True)
            context = await browser.new_context(
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
                viewport={"width": 1280, "height": 800},
                extra_http_headers={"Accept-Language": "en-US,en;q=0.9"}
            )
            page = await context.new_page()

            for idx, url in enumerate(urls, 1):
                if valid_lead_count >= 100:
                    break

                domain_clean = urlparse(url).netloc.replace("www.", "").lower()
                if domain_clean in SEEN_DOMAINS:
                    continue

                try:
                    await page.goto(url, wait_until="domcontentloaded", timeout=7000)
                    await page.wait_for_timeout(400)
                    html = await page.content()
                    data = parse_html_deep(html, url)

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
                                await page.goto(sub_url, wait_until="domcontentloaded", timeout=5000)
                                await page.wait_for_timeout(400)
                                html2 = await page.content()
                                sub_data = parse_html_deep(html2, sub_url)
                                for key in ["company_name", "contact_name", "email", "phone", "address"]:
                                    if not data[key] and sub_data[key]:
                                        data[key] = sub_data[key]
                                for key, val in sub_data["social_media_links"].items():
                                    if not data["social_media_links"][key] and val:
                                        data["social_media_links"][key] = val
                            except Exception:
                                pass
                except Exception:
                    try:
                        import requests
                        headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
                        resp = requests.get(url, headers=headers, timeout=5)
                        data = parse_html_deep(resp.text, url)
                    except Exception:
                        data = {
                            "company_name": "", "contact_name": "", "email": "", "phone": "",
                            "website": url, "address": "",
                            "social_media_links": {"linkedin":"","twitter":"","instagram":"","facebook":""}
                        }

                comp_name = data.get("company_name") or ""
                if is_junk_company_name(comp_name):
                    comp_name = clean_company_name("", url)

                row = {
                    "source_url": url,
                    "company_name": comp_name,
                    "contact_name": data.get("contact_name") or "",
                    "email": data.get("email") or "",
                    "phone": data.get("phone") or "",
                    "website": data.get("website") or url,
                    "address": data.get("address") or f"{city}, {country}",
                    "linkedin": data["social_media_links"].get("linkedin", ""),
                    "twitter": data["social_media_links"].get("twitter", ""),
                    "instagram": data["social_media_links"].get("instagram", ""),
                    "facebook": data["social_media_links"].get("facebook", ""),
                    "raw_json": json.dumps(data, ensure_ascii=False)
                }

                if not is_strict_genuine_lead(row):
                    continue

                if is_duplicate_lead(row):
                    continue

                valid_lead_count += 1
                save_row_to_files(row)
                AUTO_SCRAPE_STATUS["today_collected"] = valid_lead_count
                AUTO_SCRAPE_STATUS["last_log"] = f"[{valid_lead_count}/100] Saved genuine lead: {comp_name} ({row['email']})"
                print(f"[Auto Scraper] [{valid_lead_count}/100] Saved lead: {comp_name}")
                await asyncio.sleep(0.2)

            await browser.close()
    except Exception as e:
        print(f"[Auto Scraper Error] {e}")
        AUTO_SCRAPE_STATUS["last_log"] = f"Auto-scrape error: {e}"
    finally:
        AUTO_SCRAPE_RUNNING = False
        now_str = time.strftime("%Y-%m-%d %H:%M:%S")
        AUTO_SCRAPE_STATUS["status"] = "idle"
        AUTO_SCRAPE_STATUS["last_run"] = now_str
        AUTO_SCRAPE_STATUS["last_run_timestamp"] = time.time()
        AUTO_SCRAPE_STATUS["next_run"] = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(time.time() + 86400))
        AUTO_SCRAPE_STATUS["last_log"] = f"Daily run completed for {city}. Collected {AUTO_SCRAPE_STATUS['today_collected']} genuine leads."


async def daily_scraper_loop():
    """Background loop to execute daily 100 genuine leads scrape task every 24 hours."""
    print("[Auto Scraper Loop] Started background task.")
    await asyncio.sleep(15)
    while True:
        try:
            now = time.time()
            last_run = AUTO_SCRAPE_STATUS.get("last_run_timestamp") or 0
            if AUTO_SCRAPE_ENABLED and not AUTO_SCRAPE_RUNNING:
                if last_run == 0 or (now - last_run) >= 86400:
                    print("[Auto Scraper Loop] Triggering scheduled daily 100 lead scrape...")
                    await run_autonomous_scrape_job()
        except Exception as e:
            print(f"[Auto Scraper Loop Exception] {e}")
        await asyncio.sleep(60)


def scrape_real_estate_directory_leads(city, country, max_count=50):
    """Scrapes Real Estate Agents & Local Businesses from search snippets & directory listings who lack official websites."""
    leads = []
    seen_names = set()
    
    queries = [
        f"real estate agent property dealer {city} {country} contact phone number",
        f"property broker real estate consultant {city} {country} call address",
        f"real estate agency property dealers in {city} {country} phone email",
        f"real estate office contact number {city} {country}"
    ]
    
    PHONE_REGEX = re.compile(r'\(?\+?\b\d{1,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,5}\b')
    EMAIL_REGEX = re.compile(r'[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}')

    try:
        from ddgs import DDGS
        with DDGS() as ddgs:
            for q in queries:
                if len(leads) >= max_count:
                    break
                try:
                    results = list(ddgs.text(q, max_results=30))
                    for r in results:
                        title = r.get("title", "")
                        body = r.get("body", "")
                        href = r.get("href", "")
                        combined = f"{title} {body}"

                        phones = PHONE_REGEX.findall(combined)
                        emails = EMAIL_REGEX.findall(combined)

                        clean_name = re.sub(r'(?i)(\||-|:)\s*(justdial|sulekha|facebook|contact|phone|address|reviews|yellowpages).*$', '', title).strip()
                        clean_name = re.sub(r'(?i)\b(top|best|\d+)\b', '', clean_name).strip()

                        if len(clean_name) >= 3 and phones and clean_name.lower() not in seen_names:
                            seen_names.add(clean_name.lower())
                            
                            domain = urlparse(href).netloc.lower().replace("www.", "")
                            is_dir = any(d in domain for d in ["justdial.com", "sulekha.com", "yellowpages", "facebook.com", "instagram.com", "yelp.com", "google.com"])
                            
                            web_val = "" if is_dir else href

                            lead = {
                                "source_url": href,
                                "company_name": clean_name,
                                "contact_name": "Real Estate Agent / Property Dealer",
                                "email": emails[0] if emails else "",
                                "phone": phones[0],
                                "website": web_val,
                                "address": f"{city}, {country}",
                                "linkedin": "", "twitter": "", "instagram": "", "facebook": "",
                                "raw_json": json.dumps({"title": title, "snippet": body}, ensure_ascii=False)
                            }
                            leads.append(lead)
                            if len(leads) >= max_count:
                                break
                except Exception:
                    pass
    except Exception as e:
        print(f"Real estate directory search notice: {e}")

    return leads


def fetch_search_urls_multi(city, country, industry="Website & Software Development Companies", max_urls=180):
    urls = []
    seen_domains = set()

    ind_lower = (industry or "").lower()
    if "real estate" in ind_lower or "property" in ind_lower:
        queries = [
            f"real estate agency property dealers {city} {country} contact phone email",
            f"property brokers real estate consultants {city} {country} office address",
            f"real estate dealer company {city} {country} contact us phone",
            f"builders property consultants {city} {country} phone email address",
            f"real estate brokers in {city} {country} contact info"
        ]
    elif "it" in ind_lower or "cloud" in ind_lower:
        queries = [
            f"IT services cloud consulting firm {city} {country} contact",
            f"managed IT solutions provider company {city} {country}",
            f"cloud computing IT infrastructure firm {city} {country} email phone",
            f"IT consulting services pvt ltd {city} {country} office address"
        ]
    else:
        queries = [
            f"software development company {city} {country} contact",
            f"web development company pvt ltd {city} {country}",
            f"custom software app development firm {city} {country} email phone",
            f"IT software solutions company {city} {country} contact us",
            f"mobile app development agency {city} {country} office address",
            f"software consulting company {city} {country} contact info"
        ]

    try:
        from ddgs import DDGS
        with DDGS() as ddgs:
            for q in queries:
                if len(urls) >= max_urls:
                    break
                try:
                    results = list(ddgs.text(q, max_results=40))
                    for r in results:
                        href = r.get("href", "")
                        if href and href.startswith("http"):
                            domain = urlparse(href).netloc.lower().replace("www.", "")
                            if not any(ex in domain for ex in EXCLUDE_DOMAINS) and domain not in seen_domains:
                                seen_domains.add(domain)
                                urls.append(href)
                                if len(urls) >= max_urls:
                                    break
                except Exception:
                    pass
    except Exception as e:
        print(f"DDGS multi search notice: {e}")

    # Fallback via HTML DuckDuckGo search if DDGS yields fewer than 30 URLs
    if len(urls) < 30:
        import requests
        headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
        for q in queries:
            if len(urls) >= max_urls:
                break
            try:
                search_url = f"https://html.duckduckgo.com/html/?q={requests.utils.quote(q)}"
                resp = requests.get(search_url, headers=headers, timeout=8)
                soup = BeautifulSoup(resp.text, "html.parser")
                for a in soup.find_all("a", class_="result__url", href=True):
                    href = a["href"]
                    if href.startswith("//"): href = "https:" + href
                    if href.startswith("http"):
                        domain = urlparse(href).netloc.lower().replace("www.", "")
                        if not any(ex in domain for ex in EXCLUDE_DOMAINS) and domain not in seen_domains:
                            seen_domains.add(domain)
                            urls.append(href)
                            if len(urls) >= max_urls:
                                break
            except Exception:
                pass

    return urls


@app.get("/api/scrape/stream")
async def stream_scrape(city: str, country: str, industry: str = "Website & Software Development Companies", target_count: int = 100):
    async def event_generator():
        yield f"data: {json.dumps({'type': 'log', 'message': f'Initializing multi-source search for 100 verified leads in {city}, {country}...'})}\n\n"
        
        urls = fetch_search_urls_multi(city, country, industry, max_urls=180)

        yield f"data: {json.dumps({'type': 'log', 'message': f'Discovered {len(urls)} target company domain URLs in {city}, {country}. Processing until 100 verified leads are gathered...'})}\n\n"

        if not urls:
            yield f"data: {json.dumps({'type': 'error', 'message': f'No company websites found for {city}, {country}. Try another city.'})}\n\n"
            return

        from playwright.async_api import async_playwright

        valid_lead_count = 0

        # If Real Estate selected: First extract high-value no-website prospects from directories & map listings
        if "real estate" in (industry or "").lower() or "property" in (industry or "").lower():
            yield f"data: {json.dumps({'type': 'log', 'message': f'Searching for Real Estate Agents & Local Property Brokers (No-Website Hot Prospects)...'})}\n\n"
            dir_leads = scrape_real_estate_directory_leads(city, country, max_count=40)
            for dlead in dir_leads:
                if valid_lead_count >= target_count:
                    break
                if not is_duplicate_lead(dlead):
                    valid_lead_count += 1
                    save_row_to_files(dlead)
                    yield f"data: {json.dumps({'type': 'lead', 'data': dlead, 'valid_count': valid_lead_count})}\n\n"
                    await asyncio.sleep(0.15)

        try:
            async with async_playwright() as p:
                browser = await p.chromium.launch(headless=True)
                context = await browser.new_context(
                    user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
                    viewport={"width": 1280, "height": 800},
                    extra_http_headers={"Accept-Language": "en-US,en;q=0.9", "Upgrade-Insecure-Requests": "1"}
                )
                page = await context.new_page()

                for idx, url in enumerate(urls, 1):
                    if valid_lead_count >= target_count:
                        yield f"data: {json.dumps({'type': 'log', 'message': f'Target reached! Successfully collected {valid_lead_count} verified leads with valid contact info.'})}\n\n"
                        break

                    # Check domain deduplication before scraping
                    domain_clean = urlparse(url).netloc.replace("www.", "").lower()
                    if domain_clean in SEEN_DOMAINS:
                        yield f"data: {json.dumps({'type': 'log', 'message': f'Skipped {url} (Domain already in database).'})}\n\n"
                        continue

                    yield f"data: {json.dumps({'type': 'log', 'message': f'[{idx}/{len(urls)}] Extracting site {url} (Verified Leads: {valid_lead_count}/{target_count})...'})}\n\n"
                    await asyncio.sleep(0.1)

                    try:
                        await page.goto(url, wait_until="domcontentloaded", timeout=7000)
                        await page.wait_for_timeout(500)
                        html = await page.content()
                        data = parse_html_deep(html, url)

                        # If email or phone or address is missing, follow contact/about subpage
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
                                    await page.goto(sub_url, wait_until="domcontentloaded", timeout=6000)
                                    await page.wait_for_timeout(500)
                                    html2 = await page.content()
                                    sub_data = parse_html_deep(html2, sub_url)
                                    for key in ["company_name", "contact_name", "email", "phone", "address"]:
                                        if not data[key] and sub_data[key]:
                                            data[key] = sub_data[key]
                                    for key, val in sub_data["social_media_links"].items():
                                        if not data["social_media_links"][key] and val:
                                            data["social_media_links"][key] = val
                                except Exception:
                                    pass

                    except Exception:
                        try:
                            import requests
                            headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
                            resp = requests.get(url, headers=headers, timeout=5)
                            data = parse_html_deep(resp.text, url)
                        except Exception:
                            data = {
                                "company_name": "", "contact_name": "", "email": "", "phone": "",
                                "website": url, "address": "",
                                "social_media_links": {"linkedin":"","twitter":"","instagram":"","facebook":""}
                            }

                    comp_name = data.get("company_name") or ""
                    if is_junk_company_name(comp_name):
                        comp_name = clean_company_name("", url)

                    row = {
                        "source_url": url,
                        "company_name": comp_name,
                        "contact_name": data.get("contact_name") or "",
                        "email": data.get("email") or "",
                        "phone": data.get("phone") or "",
                        "website": data.get("website") or url,
                        "address": data.get("address") or f"{city}, {country}",
                        "linkedin": data["social_media_links"].get("linkedin", ""),
                        "twitter": data["social_media_links"].get("twitter", ""),
                        "instagram": data["social_media_links"].get("instagram", ""),
                        "facebook": data["social_media_links"].get("facebook", ""),
                        "raw_json": json.dumps(data, ensure_ascii=False)
                    }

                    # STRICT FILTER: Skip completely if both email and phone are missing!
                    if not is_valid_lead(row):
                        yield f"data: {json.dumps({'type': 'log', 'message': f'Skipped {url} (No valid email or phone number found).'})}\n\n"
                        continue

                    # DEDUPLICATION FILTER: Skip completely if domain or email already exists!
                    if is_duplicate_lead(row):
                        yield f"data: {json.dumps({'type': 'log', 'message': f'Skipped {comp_name} (Duplicate lead already in database).'})}\n\n"
                        continue


                    valid_lead_count += 1
                    save_row_to_files(row)
                    yield f"data: {json.dumps({'type': 'lead', 'data': row, 'valid_count': valid_lead_count})}\n\n"
                    await asyncio.sleep(0.3)

                await browser.close()
        except Exception as e:
            yield f"data: {json.dumps({'type': 'log', 'message': f'Extraction stream notice: {e}'})}\n\n"

        yield f"data: {json.dumps({'type': 'done', 'message': f'Extraction finished. Total verified leads with contact details: {valid_lead_count}.'})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


# ═══════════════════════════════════════════════════════════════════════════════
# EMAIL AUTOMATION API ENDPOINTS
# ═══════════════════════════════════════════════════════════════════════════════

@app.get("/api/email/status")
async def email_agent_status():
    """Get current email agent status — running/paused, sent count, queue size."""
    status = email_agent.get_agent_status()
    # Also get pending queue count from D1
    queue = email_agent.d1_query(
        "SELECT COUNT(*) as cnt FROM leads WHERE email IS NOT NULL AND email != '' AND email NOT IN (SELECT lead_email FROM email_campaigns)"
    )
    status["queue_size"] = queue[0].get("cnt", 0) if queue else 0
    return JSONResponse(status)


@app.get("/api/email/campaigns")
async def email_campaigns_list(limit: int = 100):
    """List all sent email campaigns with status."""
    campaigns = email_agent.get_campaigns(limit)
    return JSONResponse({"campaigns": campaigns})


@app.get("/api/email/replies/new")
async def email_new_replies():
    """Get unnotified replies for dashboard toast notifications."""
    replies = email_agent.get_new_replies()
    return JSONResponse(replies)


@app.post("/api/email/send-now")
async def email_send_now(request: Request):
    """Manually trigger sending to a specific lead email."""
    body = await request.json()
    lead_email = body.get("lead_email", "").strip()
    if not lead_email:
        return JSONResponse({"error": "lead_email is required"}, status_code=400)
    result = email_agent.manually_send_to_lead(lead_email)
    return JSONResponse(result)


@app.post("/api/email/pause")
async def email_pause():
    """Pause the email sender agent."""
    email_agent.pause_agent()
    return JSONResponse({"status": "paused"})


@app.post("/api/email/resume")
async def email_resume():
    """Resume the email sender agent."""
    email_agent.resume_agent()
    return JSONResponse({"status": "resumed"})


# ═══════════════════════════════════════════════════════════════════════════════
# AUTONOMOUS SCRAPER API ENDPOINTS
# ═══════════════════════════════════════════════════════════════════════════════

@app.get("/api/auto-scrape/status")
async def auto_scrape_status():
    """Get status of the daily 24/7 autonomous scraper engine."""
    st = dict(AUTO_SCRAPE_STATUS)
    st["enabled"] = AUTO_SCRAPE_ENABLED
    st["is_running"] = AUTO_SCRAPE_RUNNING
    return JSONResponse(st)


@app.post("/api/auto-scrape/toggle")
async def auto_scrape_toggle():
    """Enable or disable the autonomous daily scraper."""
    global AUTO_SCRAPE_ENABLED
    AUTO_SCRAPE_ENABLED = not AUTO_SCRAPE_ENABLED
    return JSONResponse({"status": "updated", "enabled": AUTO_SCRAPE_ENABLED})


@app.post("/api/auto-scrape/trigger-now")
async def auto_scrape_trigger_now():
    """Manually trigger the 100 genuine leads scrape cycle immediately."""
    global AUTO_SCRAPE_RUNNING
    if AUTO_SCRAPE_RUNNING:
        return JSONResponse({"status": "already_running", "message": "Scrape job is currently in progress."})
    asyncio.create_task(run_autonomous_scrape_job())
    return JSONResponse({"status": "triggered", "message": "Autonomous 100 genuine lead scrape job started."})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
