"""
Email Automation Agent — 24/7 Outreach + Reply Monitoring

Two async background jobs:
  Job A: Email Sender  — queries unsent leads from D1, sends HTML email via custom SMTP,
                          records Message-ID in email_campaigns table.
  Job B: Reply Monitor — connects via IMAP IDLE, detects client replies by matching
                          In-Reply-To / sender email, logs to email_replies table,
                          triggers dashboard notification.
"""

import os
import asyncio
import smtplib
import ssl
import email
import email.utils
import logging
import traceback
from email.message import EmailMessage
from email.utils import make_msgid, parseaddr
from datetime import datetime, timezone

try:
    from imapclient import IMAPClient
except ImportError:
    IMAPClient = None

import requests
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("email_agent")
logger.setLevel(logging.INFO)
if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("[%(asctime)s] [EmailAgent] %(message)s", datefmt="%H:%M:%S"))
    logger.addHandler(handler)

# ─── Config ───────────────────────────────────────────────────────────────────

SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_EMAIL = os.getenv("SMTP_EMAIL", "").strip()
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "").strip()
SMTP_USE_TLS = os.getenv("SMTP_USE_TLS", "true").strip().lower() == "true"

IMAP_HOST = os.getenv("IMAP_HOST", "").strip()
IMAP_PORT = int(os.getenv("IMAP_PORT", "993"))
IMAP_EMAIL = os.getenv("IMAP_EMAIL", "").strip()
IMAP_PASSWORD = os.getenv("IMAP_PASSWORD", "").strip()

NOTIFY_EMAIL = os.getenv("NOTIFY_EMAIL", "").strip()

EMAIL_SEND_DELAY = int(os.getenv("EMAIL_SEND_DELAY", "300"))       # 5 min
EMAIL_SCAN_INTERVAL = int(os.getenv("EMAIL_SCAN_INTERVAL", "300")) # 5 min

CLOUDFLARE_ACCOUNT_ID = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
CLOUDFLARE_D1_DATABASE_ID = (os.getenv("CLOUDFLARE_D1_DATABASE_ID") or os.getenv("CLOUDFLARE_DATABASE_ID") or "").strip()
CLOUDFLARE_API_TOKEN = (os.getenv("CLOUDFLARE_API_TOKEN") or os.getenv("CLOUDFLARE_D1_TOKEN") or "").strip()

EMAIL_SUBJECT = os.getenv("EMAIL_SUBJECT", "Quick Question for {company_name}")

# ─── State ────────────────────────────────────────────────────────────────────

agent_state = {
    "sender_running": False,
    "monitor_running": False,
    "paused": False,
    "emails_sent_today": 0,
    "total_sent": 0,
    "total_replies": 0,
    "last_sent_at": None,
    "last_reply_at": None,
    "pending_notifications": [],  # list of reply dicts for dashboard toasts
}


# ─── Security Masking Helper ──────────────────────────────────────────

def mask_secret(text: str) -> str:
    """Mask tokens and passwords in string outputs."""
    if not text or not isinstance(text, str):
        return ""
    if CLOUDFLARE_API_TOKEN and CLOUDFLARE_API_TOKEN in text:
        text = text.replace(CLOUDFLARE_API_TOKEN, "********")
    if SMTP_PASSWORD and SMTP_PASSWORD in text:
        text = text.replace(SMTP_PASSWORD, "********")
    if IMAP_PASSWORD and IMAP_PASSWORD in text:
        text = text.replace(IMAP_PASSWORD, "********")
    return text


# ─── D1 Helpers ───────────────────────────────────────────────────────────────

def _d1_url():
    return f"https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/d1/database/{CLOUDFLARE_D1_DATABASE_ID}/query"


def _d1_headers():
    return {
        "Authorization": f"Bearer {CLOUDFLARE_API_TOKEN}",
        "Content-Type": "application/json",
    }


def d1_query(sql, params=None):
    """Execute a single SQL query against Cloudflare D1 and return the result."""
    if not (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN):
        logger.warning("Cloudflare D1 not configured. Skipping query.")
        return None
    payload = {"sql": sql}
    if params:
        payload["params"] = params
    try:
        resp = requests.post(_d1_url(), headers=_d1_headers(), json=payload, timeout=10)
        data = resp.json()
        if resp.status_code == 200 and data.get("success"):
            results = data.get("result", [])
            if results and isinstance(results, list) and len(results) > 0:
                return results[0].get("results", [])
            return []
        else:
            err_msg = resp.text[:300]
            if "duplicate column name" not in err_msg.lower():
                logger.error(f"D1 query error: {resp.status_code} — {mask_secret(err_msg)}")
            return None
    except Exception as e:
        logger.error(f"D1 query exception: {mask_secret(str(e))}")
        return None


def init_email_tables():
    """Create email_campaigns and email_replies tables if they don't exist."""
    sql_campaigns = """
    CREATE TABLE IF NOT EXISTS email_campaigns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lead_id INTEGER NOT NULL,
        lead_email TEXT NOT NULL,
        company_name TEXT,
        contact_name TEXT,
        message_id TEXT UNIQUE,
        subject TEXT,
        status TEXT DEFAULT 'sent',
        sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        reply_detected_at DATETIME,
        reply_snippet TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    """
    sql_replies = """
    CREATE TABLE IF NOT EXISTS email_replies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id INTEGER NOT NULL,
        lead_email TEXT NOT NULL,
        company_name TEXT,
        subject TEXT,
        body_preview TEXT,
        received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        notified INTEGER DEFAULT 0
    );
    """
    # Add email_sent_at column to leads table (ignore if already exists)
    sql_alter = """
    ALTER TABLE leads ADD COLUMN email_sent_at DATETIME;
    """

    d1_query(sql_campaigns)
    d1_query(sql_replies)
    # ALTER TABLE will fail if column already exists — that's fine
    d1_query(sql_alter)
    logger.info("Email tables initialized in Cloudflare D1.")


# ─── Email Template ──────────────────────────────────────────────────────────

def load_email_template():
    """Load HTML email template from file."""
    template_path = os.path.join(os.path.dirname(__file__), "templates", "email_template.html")
    try:
        with open(template_path, "r", encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        logger.warning(f"Email template not found at {template_path}. Using default.")
        return (
            "<p>Hi {contact_name},</p>"
            "<p>I came across <strong>{company_name}</strong> and wanted to reach out.</p>"
            "<p>Would you be open to a quick conversation?</p>"
            "<p>Best regards</p>"
        )


def render_email(template, lead):
    """Fill placeholders in the email template."""
    contact = lead.get("contact_name", "").strip()
    if not contact:
        contact = "there"
    return template.replace("{company_name}", lead.get("company_name", "")).replace(
        "{contact_name}", contact
    ).replace("{website}", lead.get("website", ""))


# ─── SMTP Sender ─────────────────────────────────────────────────────────────

def send_email_smtp(to_email, subject, html_body, message_id):
    """Send a single HTML email via custom SMTP. Returns True on success."""
    msg = EmailMessage()
    msg["From"] = SMTP_EMAIL
    msg["To"] = to_email
    msg["Subject"] = subject
    msg["Message-ID"] = message_id
    msg["Date"] = email.utils.formatdate(localtime=True)
    msg.set_content("Please view this email in an HTML-capable client.", subtype="plain")
    msg.add_alternative(html_body, subtype="html")

    try:
        if SMTP_USE_TLS:
            # STARTTLS on port 587
            server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=30)
            server.ehlo()
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
        else:
            # Direct SSL on port 465
            server = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=30, context=ssl.create_default_context())

        server.login(SMTP_EMAIL, SMTP_PASSWORD)
        server.send_message(msg)
        server.quit()
        return True
    except Exception as e:
        logger.error(f"SMTP send failed to {to_email}: {e}")
        return False


# ─── Notification Email ──────────────────────────────────────────────────────

def send_notification_email(reply_from, company_name, subject, snippet):
    """Send a notification email to NOTIFY_EMAIL about a client reply."""
    if not NOTIFY_EMAIL or not SMTP_HOST:
        return
    try:
        msg = EmailMessage()
        msg["From"] = SMTP_EMAIL
        msg["To"] = NOTIFY_EMAIL
        msg["Subject"] = f"🔔 Reply from {company_name or reply_from}"
        msg["Message-ID"] = make_msgid(domain=SMTP_EMAIL.split("@")[-1] if "@" in SMTP_EMAIL else "leadagent.local")
        body = (
            f"A lead has replied to your outreach email!\n\n"
            f"From: {reply_from}\n"
            f"Company: {company_name or 'Unknown'}\n"
            f"Subject: {subject}\n\n"
            f"Preview:\n{snippet}\n\n"
            f"---\nLeadScraper Email Agent"
        )
        msg.set_content(body)

        if SMTP_USE_TLS:
            server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15)
            server.ehlo()
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
        else:
            server = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=15, context=ssl.create_default_context())

        server.login(SMTP_EMAIL, SMTP_PASSWORD)
        server.send_message(msg)
        server.quit()
        logger.info(f"Notification email sent to {NOTIFY_EMAIL}")
    except Exception as e:
        logger.error(f"Failed to send notification email: {e}")


# ─── Job A: Email Sender Loop ────────────────────────────────────────────────

async def email_sender_loop():
    """
    Continuously queries D1 for leads that haven't been emailed yet,
    sends one email every EMAIL_SEND_DELAY seconds.
    """
    agent_state["sender_running"] = True
    template = load_email_template()
    domain = SMTP_EMAIL.split("@")[-1] if "@" in SMTP_EMAIL else "leadagent.local"

    logger.info(f"Email Sender started. Delay: {EMAIL_SEND_DELAY}s, Scan interval: {EMAIL_SCAN_INTERVAL}s")

    while True:
        if agent_state["paused"]:
            await asyncio.sleep(10)
            continue

        try:
            # Query leads that have an email but haven't been emailed yet
            rows = d1_query(
                """
                SELECT l.id, l.email, l.company_name, l.contact_name, l.website
                FROM leads l
                WHERE l.email IS NOT NULL
                  AND l.email != ''
                  AND l.email NOT IN (SELECT lead_email FROM email_campaigns)
                ORDER BY l.created_at ASC
                LIMIT 50
                """
            )

            if not rows:
                logger.info(f"No unsent leads in queue. Sleeping {EMAIL_SCAN_INTERVAL}s...")
                await asyncio.sleep(EMAIL_SCAN_INTERVAL)
                continue

            logger.info(f"Found {len(rows)} unsent leads. Starting dispatch...")

            for lead in rows:
                if agent_state["paused"]:
                    logger.info("Agent paused. Stopping dispatch.")
                    break

                lead_email = lead.get("email", "").strip()
                lead_id = lead.get("id")
                company_name = lead.get("company_name", "")
                contact_name = lead.get("contact_name", "")

                if not lead_email:
                    continue

                # Generate unique Message-ID
                msg_id = make_msgid(domain=domain)

                # Render subject and body
                subject = EMAIL_SUBJECT.replace("{company_name}", company_name or "your company")
                html_body = render_email(template, lead)

                # Send via SMTP
                success = await asyncio.to_thread(send_email_smtp, lead_email, subject, html_body, msg_id)

                if success:
                    # Record in D1
                    d1_query(
                        """
                        INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
                        VALUES (?, ?, ?, ?, ?, ?, 'sent', datetime('now'))
                        """,
                        [lead_id, lead_email, company_name, contact_name, msg_id, subject]
                    )
                    # Update lead record
                    d1_query(
                        "UPDATE leads SET email_sent_at = datetime('now') WHERE id = ?",
                        [lead_id]
                    )

                    agent_state["emails_sent_today"] += 1
                    agent_state["total_sent"] += 1
                    agent_state["last_sent_at"] = datetime.now(timezone.utc).isoformat()

                    logger.info(f"✉️  Sent to {lead_email} ({company_name}) — Total: {agent_state['total_sent']}")
                else:
                    # Record failed attempt
                    d1_query(
                        """
                        INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
                        VALUES (?, ?, ?, ?, ?, ?, 'failed', datetime('now'))
                        """,
                        [lead_id, lead_email, company_name, contact_name, msg_id, subject]
                    )
                    logger.warning(f"❌ Failed to send to {lead_email} ({company_name})")

                # Rate limit: 1 email per 5 min
                logger.info(f"Waiting {EMAIL_SEND_DELAY}s before next email...")
                await asyncio.sleep(EMAIL_SEND_DELAY)

        except Exception as e:
            logger.error(f"Sender loop error: {e}\n{traceback.format_exc()}")
            await asyncio.sleep(30)

    agent_state["sender_running"] = False


# ─── Job B: Reply Monitor Loop (IMAP IDLE) ───────────────────────────────────

async def reply_monitor_loop():
    """
    Connects to IMAP server using IDLE mode to get push notifications
    for new emails. Matches replies against email_campaigns by
    In-Reply-To header or sender email.
    """
    if not IMAPClient:
        logger.error("imapclient not installed. Reply monitoring disabled. Run: pip install imapclient")
        return
    if not (IMAP_HOST and IMAP_EMAIL and IMAP_PASSWORD):
        logger.warning("IMAP not configured. Reply monitoring disabled.")
        return

    agent_state["monitor_running"] = True
    logger.info(f"Reply Monitor started. IMAP: {IMAP_HOST}:{IMAP_PORT}")

    retry_delay = 10  # exponential backoff start

    while True:
        try:
            # Run the blocking IMAP session in a thread
            await asyncio.to_thread(_imap_idle_session)
            retry_delay = 10  # reset on clean exit
        except Exception as e:
            logger.error(f"IMAP connection error: {e}")
            logger.info(f"Reconnecting in {retry_delay}s...")
            await asyncio.sleep(retry_delay)
            retry_delay = min(retry_delay * 2, 300)  # max 5 min backoff

    agent_state["monitor_running"] = False


def _imap_idle_session():
    """
    Blocking IMAP IDLE session. Runs in a thread.
    Connects, enters IDLE, waits for new emails, processes them.
    Auto-exits after ~25 min to prevent server timeout (most servers drop at 29 min).
    """
    server = None
    try:
        server = IMAPClient(IMAP_HOST, port=IMAP_PORT, ssl=True)
        server.login(IMAP_EMAIL, IMAP_PASSWORD)
        server.select_folder("INBOX")
        logger.info("IMAP connected & watching INBOX for replies...")

        # Get the current highest UID so we only process NEW emails
        messages = server.search(["ALL"])
        last_seen_uid = max(messages) if messages else 0

        idle_cycles = 0
        max_idle_cycles = 50  # ~25 min (30s each)

        while idle_cycles < max_idle_cycles:
            server.idle()
            responses = server.idle_check(timeout=30)
            server.idle_done()
            idle_cycles += 1

            if responses:
                # Check for new messages
                new_messages = server.search(["UID", f"{last_seen_uid + 1}:*"])
                new_messages = [uid for uid in new_messages if uid > last_seen_uid]

                for uid in new_messages:
                    try:
                        _process_incoming_email(server, uid)
                    except Exception as e:
                        logger.error(f"Error processing email UID {uid}: {e}")
                    last_seen_uid = max(last_seen_uid, uid)

        logger.info("IDLE cycle limit reached. Reconnecting...")

    except Exception as e:
        logger.error(f"IMAP session error: {e}")
        raise
    finally:
        if server:
            try:
                server.logout()
            except Exception:
                pass


def _process_incoming_email(server, uid):
    """Process a single incoming email — check if it's a reply to one of our campaigns."""
    fetch_data = server.fetch([uid], ["ENVELOPE", "BODY.PEEK[HEADER]", "BODY.PEEK[TEXT]"])

    if uid not in fetch_data:
        return

    msg_data = fetch_data[uid]

    # Parse headers
    raw_headers = msg_data.get(b"BODY[HEADER]", b"")
    if isinstance(raw_headers, bytes):
        raw_headers = raw_headers.decode("utf-8", errors="replace")

    parsed = email.message_from_string(raw_headers)
    from_header = parsed.get("From", "")
    subject = parsed.get("Subject", "")
    in_reply_to = parsed.get("In-Reply-To", "").strip()
    references = parsed.get("References", "").strip()

    # Extract sender email
    _, sender_email = parseaddr(from_header)
    sender_email = sender_email.lower().strip()

    if not sender_email or sender_email == IMAP_EMAIL.lower():
        return  # Skip our own sent emails

    # Get body preview
    raw_body = msg_data.get(b"BODY[TEXT]", b"")
    if isinstance(raw_body, bytes):
        body_preview = raw_body.decode("utf-8", errors="replace")[:1000]
    else:
        body_preview = str(raw_body)[:1000]

    # Try to match against our campaigns
    campaign = None

    # Primary match: In-Reply-To header matches our Message-ID
    if in_reply_to:
        rows = d1_query(
            "SELECT id, lead_email, company_name FROM email_campaigns WHERE message_id = ? LIMIT 1",
            [in_reply_to]
        )
        if rows:
            campaign = rows[0]

    # Secondary match: check References header
    if not campaign and references:
        for ref_id in references.split():
            ref_id = ref_id.strip()
            if ref_id:
                rows = d1_query(
                    "SELECT id, lead_email, company_name FROM email_campaigns WHERE message_id = ? LIMIT 1",
                    [ref_id]
                )
                if rows:
                    campaign = rows[0]
                    break

    # Tertiary match: sender email matches a lead we emailed
    if not campaign:
        rows = d1_query(
            "SELECT id, lead_email, company_name FROM email_campaigns WHERE LOWER(lead_email) = ? LIMIT 1",
            [sender_email]
        )
        if rows:
            campaign = rows[0]

    # Fallback match: check leads table directly
    if not campaign:
        rows = d1_query(
            "SELECT id, email AS lead_email, company_name FROM leads WHERE LOWER(email) = ? LIMIT 1",
            [sender_email]
        )
        if rows:
            campaign = rows[0]

    company_name = campaign.get("company_name", "") if campaign else "External Lead / Contact"
    campaign_id = campaign.get("id") if campaign else None

    logger.info(f"🔔 REPLY DETECTED from {sender_email} ({company_name}) — Subject: {subject}")

    # Record reply in D1
    d1_query(
        """
        INSERT INTO email_replies (campaign_id, lead_email, company_name, subject, body_preview, received_at, notified)
        VALUES (?, ?, ?, ?, ?, datetime('now'), 0)
        """,
        [campaign_id, sender_email, company_name, subject, body_preview[:1000]]
    )

    # Update campaign status
    d1_query(
        """
        UPDATE email_campaigns
        SET status = 'replied', reply_detected_at = datetime('now'), reply_snippet = ?
        WHERE id = ?
        """,
        [body_preview[:500], campaign_id]
    )

    # Update agent state for dashboard notification
    agent_state["total_replies"] += 1
    agent_state["last_reply_at"] = datetime.now(timezone.utc).isoformat()
    agent_state["pending_notifications"].append({
        "from": sender_email,
        "company": company_name,
        "subject": subject,
        "snippet": body_preview[:200],
        "time": datetime.now(timezone.utc).isoformat(),
    })

    # Send notification email to admin
    try:
        send_notification_email(sender_email, company_name, subject, body_preview[:500])
    except Exception as e:
        logger.error(f"Notification email error: {e}")


# ─── API Helpers (called from app.py routes) ─────────────────────────────────

def get_agent_status():
    """Return current agent status dict for the /api/email/status endpoint."""
    return {
        "sender_running": agent_state["sender_running"],
        "monitor_running": agent_state["monitor_running"],
        "paused": agent_state["paused"],
        "emails_sent_today": agent_state["emails_sent_today"],
        "total_sent": agent_state["total_sent"],
        "total_replies": agent_state["total_replies"],
        "last_sent_at": agent_state["last_sent_at"],
        "last_reply_at": agent_state["last_reply_at"],
        "smtp_configured": bool(SMTP_HOST and SMTP_EMAIL and SMTP_PASSWORD),
        "imap_configured": bool(IMAP_HOST and IMAP_EMAIL and IMAP_PASSWORD),
    }


def get_campaigns(limit=100):
    """Fetch recent email campaigns from D1."""
    rows = d1_query(
        "SELECT id, lead_email, company_name, contact_name, subject, status, sent_at, reply_detected_at, reply_snippet FROM email_campaigns ORDER BY sent_at DESC LIMIT ?",
        [limit]
    )
    return rows or []


def get_new_replies():
    """Fetch unnotified replies and mark them as notified. Also returns in-memory pending notifications."""
    # Get from DB
    db_replies = d1_query(
        "SELECT id, lead_email, company_name, subject, body_preview, received_at FROM email_replies WHERE notified = 0 ORDER BY received_at DESC LIMIT 20"
    )

    # Mark as notified
    if db_replies:
        for r in db_replies:
            d1_query("UPDATE email_replies SET notified = 1 WHERE id = ?", [r.get("id")])

    # Also drain in-memory pending notifications
    pending = agent_state["pending_notifications"][:]
    agent_state["pending_notifications"].clear()

    return {
        "db_replies": db_replies or [],
        "live_replies": pending,
    }


def pause_agent():
    agent_state["paused"] = True
    logger.info("⏸️  Email agent PAUSED by user.")


def resume_agent():
    agent_state["paused"] = False
    logger.info("▶️  Email agent RESUMED by user.")


def manually_send_to_lead(lead_email):
    """Manually queue a single email send to a specific lead email."""
    if not (SMTP_HOST and SMTP_EMAIL and SMTP_PASSWORD):
        return {"error": "SMTP not configured"}

    # Check if already sent
    existing = d1_query(
        "SELECT id FROM email_campaigns WHERE lead_email = ? LIMIT 1",
        [lead_email]
    )
    if existing:
        return {"error": f"Email already sent to {lead_email}"}

    # Get lead details
    lead_rows = d1_query(
        "SELECT id, email, company_name, contact_name, website FROM leads WHERE email = ? LIMIT 1",
        [lead_email]
    )
    if not lead_rows:
        return {"error": f"Lead not found with email {lead_email}"}

    lead = lead_rows[0]
    template = load_email_template()
    domain = SMTP_EMAIL.split("@")[-1] if "@" in SMTP_EMAIL else "leadagent.local"
    msg_id = make_msgid(domain=domain)
    subject = EMAIL_SUBJECT.replace("{company_name}", lead.get("company_name", "your company"))
    html_body = render_email(template, lead)

    success = send_email_smtp(lead_email, subject, html_body, msg_id)

    if success:
        d1_query(
            """
            INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
            VALUES (?, ?, ?, ?, ?, ?, 'sent', datetime('now'))
            """,
            [lead.get("id"), lead_email, lead.get("company_name", ""), lead.get("contact_name", ""), msg_id, subject]
        )
        d1_query("UPDATE leads SET email_sent_at = datetime('now') WHERE id = ?", [lead.get("id")])
        agent_state["total_sent"] += 1
        return {"success": True, "message": f"Email sent to {lead_email}"}
    else:
        return {"error": f"SMTP send failed to {lead_email}"}
