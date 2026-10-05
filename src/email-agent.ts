// ─── Email Automation Agent ──────────────────────────────────────────────────
// 24/7 Email Outreach & Reply Monitoring for Cloudflare Workers
// Ported from Python email_agent.py
//
// NOTE: On Cloudflare Workers, long-running loops are NOT possible.
// Instead, email sending and IMAP checking are triggered via Cron Triggers.
// Each cron invocation sends 1 email and checks for 1 batch of replies.

import type { Env } from "../env.d";
import { checkMxRecords, validateGenuineEmail } from "./utils";

// ─── Email Template ─────────────────────────────────────────────────────────

// The default HTML email template (from public/email_template.html)
const EMAIL_TEMPLATE_FALLBACK = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>Let's build your next digital product</title>
<style>
  body{margin:0;padding:0;background:#EEF2F7;}
  table{border-collapse:collapse;}
  img{border:0;display:block;}
  a{text-decoration:none;}
  @media only screen and (max-width:620px){
    .wrap{width:100% !important;}
    .pad{padding-left:22px !important;padding-right:22px !important;}
    .h1{font-size:28px !important;line-height:36px !important;}
    .col{display:block !important;width:100% !important;}
    .gap{padding-bottom:12px !important;}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#EEF2F7;">

<!-- Preheader (hidden preview text) -->
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#EEF2F7;">
  Websites, apps and AI agents that automate your business. Let's talk this week.
</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2F7;">
<tr><td align="center" style="padding:28px 12px;">

  <table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;background:#FFFFFF;border-radius:16px;overflow:hidden;">

    <!-- HEADER / HERO -->
    <tr>
      <td class="pad" style="background:#0F172A;background-image:linear-gradient(135deg,#0F172A 0%,#1E3A8A 60%,#4F46E5 100%);padding:40px 40px 44px 40px;">
        <p style="margin:0 0 28px 0;font-family:Arial,Helvetica,sans-serif;font-size:18px;font-weight:bold;color:#FFFFFF;">
          &#9670; NAVOTO PVT. LTD.
        </p>
        <h1 class="h1" style="margin:0 0 16px 0;font-family:Georgia,'Times New Roman',serif;font-size:36px;line-height:44px;font-weight:bold;color:#FFFFFF;">
          Grow faster with software that works while you sleep.
        </h1>
        <p style="margin:0 0 28px 0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:26px;color:#C7D2FE;">
          We build websites, mobile apps and AI agents that take repetitive work off your team, so you can focus on customers and growth.
        </p>
        <table role="presentation" cellpadding="0" cellspacing="0">
          <tr>
            <td style="background:#FBBF24;border-radius:8px;">
              <a href="tel:+918287149587" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#0F172A;">Book a free consultation</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- INTRO -->
    <tr>
      <td class="pad" style="padding:36px 40px 8px 40px;">
        <p style="margin:0 0 12px 0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:26px;color:#334155;">Hello {contact_name},</p>
        <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:26px;color:#334155;">
          Is your business ({company_name}) still doing manual work that software could handle? We are a software development company that helps businesses go fully digital, from a new website to a complete automation system. Here is what we can do for you:
        </p>
      </td>
    </tr>

    <!-- SERVICES -->
    <tr>
      <td class="pad" style="padding:20px 40px 8px 40px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td class="col gap" width="50%" valign="top" style="padding:0 8px 16px 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9;border-radius:12px;">
                <tr><td style="padding:22px 20px;">
                  <p style="margin:0 0 8px 0;font-size:28px;">&#127760;</p>
                  <p style="margin:0 0 6px 0;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#0F172A;">Dynamic websites</p>
                  <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#475569;">Fast, responsive sites that look great on every screen and turn visitors into customers.</p>
                </td></tr>
              </table>
            </td>
            <td class="col gap" width="50%" valign="top" style="padding:0 0 16px 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9;border-radius:12px;">
                <tr><td style="padding:22px 20px;">
                  <p style="margin:0 0 8px 0;font-size:28px;">&#128241;</p>
                  <p style="margin:0 0 6px 0;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#0F172A;">Mobile &amp; web apps</p>
                  <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#475569;">Custom apps built around how your business actually runs, ready to scale.</p>
                </td></tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="col gap" width="50%" valign="top" style="padding:0 8px 0 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9;border-radius:12px;">
                <tr><td style="padding:22px 20px;">
                  <p style="margin:0 0 8px 0;font-size:28px;">&#9881;&#65039;</p>
                  <p style="margin:0 0 6px 0;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#0F172A;">Business automation</p>
                  <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#475569;">Connect your tools and remove manual tasks like billing, reports and follow-ups.</p>
                </td></tr>
              </table>
            </td>
            <td class="col" width="50%" valign="top" style="padding:0 0 0 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2FF;border-radius:12px;border:1px solid #C7D2FE;">
                <tr><td style="padding:22px 20px;">
                  <p style="margin:0 0 8px 0;font-size:28px;">&#129302;</p>
                  <p style="margin:0 0 6px 0;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#3730A3;">AI agent automation</p>
                  <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#475569;">AI agents that answer customers, qualify leads and handle daily work around the clock.</p>
                </td></tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- WHY US -->
    <tr>
      <td class="pad" style="padding:32px 40px 8px 40px;">
        <h2 style="margin:0 0 14px 0;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:32px;color:#0F172A;">Why businesses work with us</h2>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:24px;color:#334155;">
          <tr><td width="26" valign="top" style="color:#4F46E5;font-weight:bold;">&#10003;</td><td style="padding-bottom:8px;">Clear timelines and regular progress updates</td></tr>
          <tr><td width="26" valign="top" style="color:#4F46E5;font-weight:bold;">&#10003;</td><td style="padding-bottom:8px;">Clean, secure code that is easy to maintain and grow</td></tr>
          <tr><td width="26" valign="top" style="color:#4F46E5;font-weight:bold;">&#10003;</td><td style="padding-bottom:8px;">Affordable pricing with support after launch</td></tr>
          <tr><td width="26" valign="top" style="color:#4F46E5;font-weight:bold;">&#10003;</td><td>A free discovery call to map out your idea, with no obligation</td></tr>
        </table>
      </td>
    </tr>

    <!-- CTA BLOCK -->
    <tr>
      <td class="pad" style="padding:28px 40px 40px 40px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0F172A;border-radius:14px;">
          <tr>
            <td align="center" style="padding:32px 24px;">
              <p style="margin:0 0 8px 0;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:32px;font-weight:bold;color:#FFFFFF;">Have a project in mind?</p>
              <p style="margin:0 0 22px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:24px;color:#CBD5E1;">Tell us what you need and we will reply with a plan and a quote.</p>
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background:#FBBF24;border-radius:8px;">
                    <a href="mailto:vicky04804@gmail.com?subject=Hi%20-%20I%20want%20to%20discuss%20a%20project&body=Hi%2C%20I%20am%20interested%20in%20your%20services." style="display:inline-block;padding:14px 26px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;color:#0F172A;">Reply “Hi” by email</a>
                  </td>
                </tr>
              </table>
              <p style="margin:18px 0 0 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:24px;color:#FFFFFF;">
                &#128222; <a href="tel:+918287149587" style="color:#FDE68A;font-weight:bold;">+91 82871 49587</a>
                &nbsp;&nbsp;|&nbsp;&nbsp;
                &#9993;&#65039; <a href="mailto:vicky04804@gmail.com" style="color:#FDE68A;font-weight:bold;">vicky04804@gmail.com</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>

    <!-- FOOTER -->
    <tr>
      <td class="pad" align="center" style="background:#F8FAFC;padding:24px 40px;border-top:1px solid #E2E8F0;">
        <p style="margin:0 0 6px 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:20px;color:#64748B;">
          <strong>Navoto Pvt. Ltd.</strong> &middot; Delhi 110044, India
        </p>
        <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#94A3B8;">
          You are receiving this email because we believe our services can help your business.
          If you prefer not to hear from us, <a href="mailto:vicky04804@gmail.com?subject=Unsubscribe" style="color:#64748B;text-decoration:underline;">unsubscribe here</a>.
        </p>
      </td>
    </tr>

  </table>

</td></tr>
</table>
</body>
</html>`;

/**
 * Load the HTML email template.
 * In Cloudflare Workers, we embed it or fetch from R2.
 */
export async function loadEmailTemplate(env: Env): Promise<string> {
  try {
    // Try loading from R2 bucket (if uploaded)
    const obj = await env.LEADS_BUCKET.get("templates/email_template.html");
    if (obj) {
      return await obj.text();
    }
  } catch {
    // Fallback to embedded HTML template
  }
  return EMAIL_TEMPLATE_FALLBACK;
}

/**
 * Fill placeholders in the email template.
 */
export function renderEmail(
  template: string,
  lead: { company_name?: string; contact_name?: string; website?: string }
): string {
  const contact = (lead.contact_name || "").trim() || "Business Owner";
  const company = (lead.company_name || "").trim() || "your company";
  return template
    .replace(/{company_name}/g, company)
    .replace(/{contact_name}/g, contact)
    .replace(/{website}/g, lead.website || "");
}

// ─── SMTP Email Sender via Cloudflare TCP Sockets ───────────────────────────

/**
 * Generate a unique Message-ID for email tracking.
 */
function generateMessageId(domain: string): string {
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 12);
  return `<${timestamp}.${random}@${domain}>`;
}

/**
 * Build a complete MIME email message string.
 */
function buildMimeMessage(opts: {
  from: string;
  to: string;
  subject: string;
  htmlBody: string;
  messageId: string;
}): string {
  const boundary = `----=_Part_${Date.now()}_${Math.random().toString(36).substring(2)}`;
  const date = new Date().toUTCString();
  const safeFrom = opts.from.replace(/[\r\n]/g, "").trim();
  const safeTo = opts.to.replace(/[\r\n]/g, "").trim();
  const safeSubject = opts.subject.replace(/[\r\n]/g, "").trim();
  const safeMsgId = opts.messageId.replace(/[\r\n]/g, "").trim();

  return [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    `Message-ID: ${safeMsgId}`,
    `Date: ${date}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    `Please view this email in an HTML-capable client.`,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset=UTF-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    opts.htmlBody,
    ``,
    `--${boundary}--`,
  ].join("\r\n");
}

/**
 * Send an email via SMTP using Cloudflare TCP Sockets (cloudflare:sockets).
 */
export async function sendEmailSMTP(
  env: Env,
  toEmail: string,
  subject: string,
  htmlBody: string,
  messageId: string
): Promise<boolean> {
  const smtpHost = env.SMTP_HOST;
  const smtpPort = parseInt(env.SMTP_PORT || "587", 10);
  const smtpEmail = env.SMTP_EMAIL;
  const smtpPassword = env.SMTP_PASSWORD;

  if (!smtpHost || !smtpEmail || !smtpPassword) {
    console.error("[SMTP] Not configured. Skipping send.");
    return false;
  }

  try {
    // Import Cloudflare TCP sockets
    const { connect } = await import("cloudflare:sockets" as any);

    const isDirectTls = smtpPort === 465;
    let socket = connect(
      { hostname: smtpHost, port: smtpPort },
      { secureTransport: isDirectTls ? "on" : "starttls" }
    );
    let writer = socket.writable.getWriter();
    let reader = socket.readable.getReader();

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    // Helper to read complete multi-chunk SMTP response
    async function readResponse(): Promise<string> {
      let response = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          response += decoder.decode(value, { stream: true });
        }
        const lines = response.trimEnd().split("\r\n");
        const lastLine = lines[lines.length - 1];
        if (lastLine && /^\d{3} /.test(lastLine)) {
          break;
        }
      }
      return response;
    }

    // Helper to send command
    async function sendCommand(cmd: string): Promise<string> {
      await writer.write(encoder.encode(cmd + "\r\n"));
      return await readResponse();
    }

    // SMTP Handshake
    const greeting = await readResponse();
    if (!greeting.startsWith("220")) {
      console.error("[SMTP] Connection greeting error:", greeting);
      await writer.close();
      return false;
    }

    await sendCommand(`EHLO lead-scraper-ai`);

    if (!isDirectTls) {
      // STARTTLS upgrade for port 587
      const starttlsResp = await sendCommand("STARTTLS");
      if (!starttlsResp.startsWith("220")) {
        console.error("[SMTP] STARTTLS rejected:", starttlsResp);
        await writer.close();
        return false;
      }

      // Release previous locks before TLS upgrade
      writer.releaseLock();
      reader.releaseLock();

      // Upgrade socket connection to TLS and obtain NEW reader and writer
      const secureSocket = socket.startTls();
      writer = secureSocket.writable.getWriter();
      reader = secureSocket.readable.getReader();

      // Re-EHLO after TLS upgrade
      await sendCommand(`EHLO lead-scraper-ai`);
    }

    // AUTH LOGIN
    const authCmdResp = await sendCommand("AUTH LOGIN");
    if (!authCmdResp.startsWith("334")) {
      console.error("[SMTP] AUTH LOGIN command failed:", authCmdResp);
      await writer.close();
      return false;
    }

    const userResp = await sendCommand(btoa(smtpEmail));
    if (!userResp.startsWith("334")) {
      console.error("[SMTP] Username rejected:", userResp);
      await writer.close();
      return false;
    }

    const authResp = await sendCommand(btoa(smtpPassword));
    if (!authResp.startsWith("235")) {
      console.error("[SMTP] Authentication failed:", authResp);
      await writer.close();
      return false;
    }

    // MAIL FROM / RCPT TO / DATA
    const mailResp = await sendCommand(`MAIL FROM:<${smtpEmail}>`);
    if (!mailResp.startsWith("250")) {
      console.error("[SMTP] MAIL FROM failed:", mailResp);
      await writer.close();
      return false;
    }

    const rcptResp = await sendCommand(`RCPT TO:<${toEmail}>`);
    if (!rcptResp.startsWith("250")) {
      console.error("[SMTP] RCPT TO failed:", rcptResp);
      await writer.close();
      return false;
    }

    const dataCmdResp = await sendCommand("DATA");
    if (!dataCmdResp.startsWith("354")) {
      console.error("[SMTP] DATA failed:", dataCmdResp);
      await writer.close();
      return false;
    }

    // Build and send the full MIME message
    const message = buildMimeMessage({
      from: smtpEmail,
      to: toEmail,
      subject,
      htmlBody,
      messageId,
    });

    await writer.write(encoder.encode(message + "\r\n.\r\n"));
    const dataResp = await readResponse();

    await sendCommand("QUIT");
    await writer.close();

    if (dataResp.startsWith("250")) {
      console.log(`[SMTP] ✉️ Sent HTML email to ${toEmail}`);
      return true;
    } else {
      console.error(`[SMTP] Send failed: ${dataResp}`);
      return false;
    }
  } catch (e) {
    console.error(`[SMTP] Exception sending to ${toEmail}: ${e}`);
    return false;
  }
}

// ─── Email Sender Job (called from Cron) ────────────────────────────────────

/**
 * Process one batch of unsent leads: send outreach emails.
 * Called from the scheduled cron trigger handler.
 */
export async function processEmailSendBatch(env: Env, batchSize = 5): Promise<number> {
  const template = await loadEmailTemplate(env);
  const smtpEmail = env.SMTP_EMAIL || "";
  const domain = smtpEmail.includes("@") ? smtpEmail.split("@")[1] : "leadagent.local";
  const emailSubject = env.EMAIL_SUBJECT || "Quick Question for {company_name}";

  let sentCount = 0;

  try {
    // Query leads that haven't been emailed yet
    const result = await env.DB.prepare(
      `SELECT l.id, l.email, l.company_name, l.contact_name, l.website
       FROM leads l
       WHERE l.email IS NOT NULL AND l.email != ''
         AND l.email NOT IN (SELECT lead_email FROM email_campaigns)
       ORDER BY l.created_at ASC
       LIMIT ?`
    )
      .bind(batchSize)
      .all<{
        id: number;
        email: string;
        company_name: string;
        contact_name: string;
        website: string;
      }>();

    if (!result.results || result.results.length === 0) {
      console.log("[Email Agent] No unsent leads in queue.");
      return 0;
    }

    console.log(`[Email Agent] Found ${result.results.length} unsent leads. Starting dispatch...`);

    for (const lead of result.results) {
      const leadEmail = (lead.email || "").trim();
      if (!leadEmail || !validateGenuineEmail(leadEmail)) continue;

      const msgId = generateMessageId(domain);
      const subject = emailSubject.replace("{company_name}", lead.company_name || "your company");

      // Verify MX records before attempting SMTP delivery
      const hasMx = await checkMxRecords(leadEmail);
      if (!hasMx) {
        console.warn(`[Email Agent] ❌ Skipping ${leadEmail} — Domain has no valid MX records.`);
        await env.DB.prepare(
          `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, 'invalid_domain', datetime('now'))`
        )
          .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, subject)
          .run();
        continue;
      }

      const htmlBody = renderEmail(template, lead);

      const success = await sendEmailSMTP(env, leadEmail, subject, htmlBody, msgId);

      if (success) {
        await env.DB.prepare(
          `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, 'sent', datetime('now'))`
        )
          .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, subject)
          .run();

        await env.DB.prepare("UPDATE leads SET email_sent_at = datetime('now') WHERE id = ?")
          .bind(lead.id)
          .run();

        sentCount++;
        console.log(`[Email Agent] ✉️ Sent to ${leadEmail} (${lead.company_name})`);
      } else {
        await env.DB.prepare(
          `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, 'failed', datetime('now'))`
        )
          .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, subject)
          .run();
        console.warn(`[Email Agent] ❌ Failed to send to ${leadEmail}`);
      }
    }
  } catch (e) {
    console.error("[Email Agent] Batch send error:", e);
  }

  return sentCount;
}

// ─── API Helpers ────────────────────────────────────────────────────────────

/**
 * Get email agent status for the dashboard.
 */
export async function getAgentStatus(env: Env): Promise<Record<string, any>> {
  const totalSent = await env.DB.prepare("SELECT COUNT(*) as cnt FROM email_campaigns WHERE status = 'sent'").first<{
    cnt: number;
  }>();
  const totalReplies = await env.DB.prepare("SELECT COUNT(*) as cnt FROM email_replies").first<{ cnt: number }>();
  const queueSize = await env.DB.prepare(
    "SELECT COUNT(*) as cnt FROM leads WHERE email IS NOT NULL AND email != '' AND email NOT IN (SELECT lead_email FROM email_campaigns)"
  ).first<{ cnt: number }>();

  return {
    sender_running: true,
    monitor_running: true,
    paused: false,
    total_sent: totalSent?.cnt || 0,
    total_replies: totalReplies?.cnt || 0,
    queue_size: queueSize?.cnt || 0,
    smtp_configured: Boolean(env.SMTP_HOST && env.SMTP_EMAIL && env.SMTP_PASSWORD),
    imap_configured: Boolean(env.IMAP_HOST && env.IMAP_EMAIL && env.IMAP_PASSWORD),
  };
}

/**
 * Get recent email campaigns.
 */
export async function getCampaigns(env: Env, limit = 100): Promise<any[]> {
  const result = await env.DB.prepare(
    `SELECT id, lead_email, company_name, contact_name, subject, status, sent_at, reply_detected_at, reply_snippet
     FROM email_campaigns ORDER BY sent_at DESC LIMIT ?`
  )
    .bind(limit)
    .all();
  return result.results || [];
}

/**
 * Get unnotified email replies.
 */
export async function getNewReplies(env: Env): Promise<{ db_replies: any[]; live_replies: any[] }> {
  const result = await env.DB.prepare(
    "SELECT id, lead_email, company_name, subject, body_preview, received_at FROM email_replies WHERE notified = 0 ORDER BY received_at DESC LIMIT 20"
  ).all();

  const dbReplies = result.results || [];

  // Mark as notified
  if (dbReplies.length > 0) {
    const batch = dbReplies.map((r: any) =>
      env.DB.prepare("UPDATE email_replies SET notified = 1 WHERE id = ?").bind(r.id)
    );
    await env.DB.batch(batch);
  }

  return {
    db_replies: dbReplies,
    live_replies: [],
  };
}

/**
 * Manually send an email to a specific lead.
 */
export async function manuallySendToLead(
  env: Env,
  leadEmail: string
): Promise<{ success?: boolean; error?: string; message?: string }> {
  if (!env.SMTP_HOST || !env.SMTP_EMAIL || !env.SMTP_PASSWORD) {
    return { error: "SMTP not configured" };
  }

  // Check if already sent
  const existing = await env.DB.prepare("SELECT id FROM email_campaigns WHERE lead_email = ? LIMIT 1")
    .bind(leadEmail)
    .first();
  if (existing) {
    return { error: `Email already sent to ${leadEmail}` };
  }

  // Get lead details
  const lead = await env.DB.prepare("SELECT id, email, company_name, contact_name, website FROM leads WHERE email = ? LIMIT 1")
    .bind(leadEmail)
    .first<{ id: number; email: string; company_name: string; contact_name: string; website: string }>();

  if (!lead) {
    return { error: `Lead not found with email ${leadEmail}` };
  }

  if (!validateGenuineEmail(leadEmail)) {
    return { error: `Invalid email address format: ${leadEmail}` };
  }

  // Verify MX records before manual send
  const hasMx = await checkMxRecords(leadEmail);
  if (!hasMx) {
    return { error: `Mailbox domain has no valid MX mail records: ${leadEmail}` };
  }

  const template = await loadEmailTemplate(env);
  const domain = env.SMTP_EMAIL.includes("@") ? env.SMTP_EMAIL.split("@")[1] : "leadagent.local";
  const msgId = generateMessageId(domain);
  const emailSubject = (env.EMAIL_SUBJECT || "Quick Question for {company_name}").replace(
    "{company_name}",
    lead.company_name || "your company"
  );
  const htmlBody = renderEmail(template, lead);

  const success = await sendEmailSMTP(env, leadEmail, emailSubject, htmlBody, msgId);

  if (success) {
    await env.DB.prepare(
      `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, 'sent', datetime('now'))`
    )
      .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, emailSubject)
      .run();

    await env.DB.prepare("UPDATE leads SET email_sent_at = datetime('now') WHERE id = ?").bind(lead.id).run();

    return { success: true, message: `Email sent to ${leadEmail}` };
  }

  return { error: `SMTP send failed to ${leadEmail}` };
}
