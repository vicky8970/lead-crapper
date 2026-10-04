// ─── Email Automation Agent ──────────────────────────────────────────────────
// 24/7 Email Outreach & Reply Monitoring for Cloudflare Workers
// Ported from Python email_agent.py
//
// NOTE: On Cloudflare Workers, long-running loops are NOT possible.
// Instead, email sending and IMAP checking are triggered via Cron Triggers.
// Each cron invocation sends 1 email and checks for 1 batch of replies.

import type { Env } from "../env.d";

// ─── Email Template ─────────────────────────────────────────────────────────

// The email template is embedded as a string constant.
// In production, this could be stored in KV or R2 and loaded dynamically.
const EMAIL_TEMPLATE_FALLBACK = `<p>Hi {contact_name},</p>
<p>I came across <strong>{company_name}</strong> and wanted to reach out.</p>
<p>Would you be open to a quick conversation?</p>
<p>Best regards</p>`;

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
    // Fallback to embedded template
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
  const contact = (lead.contact_name || "").trim() || "there";
  return template
    .replace(/{company_name}/g, lead.company_name || "")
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

  return [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject}`,
    `Message-ID: ${opts.messageId}`,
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
 * This replaces the Python smtplib implementation.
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

    const socket = connect(`${smtpHost}:${smtpPort}`, { secureTransport: "starttls" });
    const writer = socket.writable.getWriter();
    const reader = socket.readable.getReader();

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    // Helper to read response
    async function readResponse(): Promise<string> {
      const { value } = await reader.read();
      return value ? decoder.decode(value) : "";
    }

    // Helper to send command
    async function sendCommand(cmd: string): Promise<string> {
      await writer.write(encoder.encode(cmd + "\r\n"));
      return await readResponse();
    }

    // SMTP Handshake
    await readResponse(); // Server greeting
    await sendCommand(`EHLO lead-scraper-ai`);

    // STARTTLS upgrade
    await sendCommand("STARTTLS");
    await socket.startTls();

    // Re-EHLO after TLS
    await sendCommand(`EHLO lead-scraper-ai`);

    // AUTH LOGIN
    await sendCommand("AUTH LOGIN");
    await sendCommand(btoa(smtpEmail));
    const authResp = await sendCommand(btoa(smtpPassword));

    if (!authResp.startsWith("235")) {
      console.error("[SMTP] Authentication failed:", authResp);
      await writer.close();
      return false;
    }

    // MAIL FROM / RCPT TO / DATA
    await sendCommand(`MAIL FROM:<${smtpEmail}>`);
    await sendCommand(`RCPT TO:<${toEmail}>`);
    await sendCommand("DATA");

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
      console.log(`[SMTP] ✉️ Sent to ${toEmail}`);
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
      if (!leadEmail) continue;

      const msgId = generateMessageId(domain);
      const subject = emailSubject.replace("{company_name}", lead.company_name || "your company");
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
