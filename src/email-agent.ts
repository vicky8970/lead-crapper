// ─── Email Automation Agent ──────────────────────────────────────────────────
// 24/7 Email Outreach & Reply Monitoring for Cloudflare Workers
// Ported from Python email_agent.py
//
// NOTE: On Cloudflare Workers, long-running loops are NOT possible.
// Instead, email sending and IMAP checking are triggered via Cron Triggers.
// Each cron invocation sends 1 email and checks for 1 batch of replies.

import type { Env } from "../env.d";
import { checkMxRecords, validateGenuineEmail } from "./utils";
import { checkMailboxViaSmtp } from "./verifier";
import { sendViaResend } from "./resend";

// ─── Plain Text Email Generator ─────────────────────────────────────────────
// Plain text cold emails land in Primary inbox. HTML templates go to Promotions/Spam.
// Rules: No images, no HTML, max 1 link, conversational tone, short (4-6 sentences).

/**
 * Generate a personalized plain text cold outreach email.
 * Designed to land in Primary inbox, not Promotions or Spam.
 */
export function generateOutreachEmail(lead: {
  company_name?: string;
  contact_name?: string;
  website?: string;
}): string {
  const contact = (lead.contact_name || "").trim() || "there";
  const company = (lead.company_name || "").trim() || "your company";

  return [
    `Hi ${contact},`,
    ``,
    `I wanted to reach out to see if ${company} has any upcoming requirements for website development, mobile apps, business automation, or any other software solutions.`,
    ``,
    `At Zuxxis, we help businesses turn their ideas into reality by delivering high-quality, reliable, and cost-effective technology solutions. While we're a growing company, our team has strong technical expertise and a commitment to delivering professional results at affordable prices.`,
    ``,
    `Whether you're looking to build a new website, automate repetitive tasks, develop a custom application, or improve your existing digital systems, we'd be happy to help.`,
    ``,
    `Have a project in mind or need help with anything development-related? Feel free to reach out. We'd love to understand your requirements and provide a solution that fits your goals and budget.`,
    ``,
    `You can also explore our website to learn more about us and see our work: https://zuxxis.in/`,
    ``,
    `Looking forward to connecting with you.`,
    ``,
    `Best regards,`,
    `Vicky`,
    `Zuxxis — Software & Automation`,
    `Website: https://zuxxis.in/`,
    `Phone: +91 82871 49587 | +91 70558 54557`,
  ].join("\n");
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
 * Build a simple plain text MIME email message.
 * No HTML, no multipart — just text/plain for maximum deliverability.
 */
function buildMimeMessage(opts: {
  from: string;
  to: string;
  subject: string;
  textBody: string;
  messageId: string;
}): string {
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
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    opts.textBody,
  ].join("\r\n");
}

/**
 * Send a plain text email via SMTP using Cloudflare TCP Sockets or Resend API.
 */
export async function sendEmailSMTP(
  env: Env,
  toEmail: string,
  subject: string,
  textBody: string,
  messageId: string
): Promise<boolean> {
  // If Resend API is configured, use Resend (recommended & reliable)
  if (env.RESEND_API_KEY) {
    const res = await sendViaResend(env, {
      to: toEmail,
      subject,
      text: textBody,
    });
    return res.success;
  }

  const smtpHost = env.SMTP_HOST;
  const smtpPort = parseInt(env.SMTP_PORT || "587", 10);
  const smtpEmail = env.SMTP_EMAIL;
  const smtpPassword = env.SMTP_PASSWORD;

  if (!smtpHost || !smtpEmail || !smtpPassword) {
    console.error("[Email Dispatcher] Neither Resend nor SMTP is configured. Skipping send.");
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

    // Build and send the plain text MIME message
    const message = buildMimeMessage({
      from: smtpEmail,
      to: toEmail,
      subject,
      textBody,
      messageId,
    });

    await writer.write(encoder.encode(message + "\r\n.\r\n"));
    const dataResp = await readResponse();

    await sendCommand("QUIT");
    await writer.close();

    if (dataResp.startsWith("250")) {
      console.log(`[SMTP] Sent plain text email to ${toEmail}`);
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
  const senderEmail = env.RESEND_FROM_EMAIL || env.SMTP_EMAIL || "reply@zuxxis.in";
  const domain = senderEmail.includes("@") ? senderEmail.split("@")[1] : "zuxxis.in";
  const emailSubject = env.EMAIL_SUBJECT || "Quick question about {company_name}";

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

      // Verify MX records before attempting delivery
      const hasMx = await checkMxRecords(leadEmail);
      if (!hasMx) {
        console.warn(`[Email Agent] Skipping ${leadEmail} — Domain has no valid MX records.`);
        await env.DB.prepare(
          `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, 'invalid_domain', datetime('now'))`
        )
          .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, subject)
          .run();
        continue;
      }

      // Deep SMTP Mailbox existence check before dispatching to Resend
      // Completely eliminates bounces and prevents domain suppression on Resend
      const mailboxCheck = await checkMailboxViaSmtp(leadEmail, domain);
      if (!mailboxCheck.exists) {
        console.warn(`[Email Agent] Suppressing ${leadEmail} — Mailbox does not exist (${mailboxCheck.reason}). Skipped to prevent bounce.`);
        await env.DB.prepare(
          `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, 'invalid_mailbox', datetime('now'))`
        )
          .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, subject)
          .run();
        continue;
      }

      // Generate plain text email (no HTML = lands in Primary inbox)
      const textBody = generateOutreachEmail(lead);

      const success = await sendEmailSMTP(env, leadEmail, subject, textBody, msgId);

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
        console.log(`[Email Agent] Sent to ${leadEmail} (${lead.company_name})`);
      } else {
        await env.DB.prepare(
          `INSERT INTO email_campaigns (lead_id, lead_email, company_name, contact_name, message_id, subject, status, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, 'failed', datetime('now'))`
        )
          .bind(lead.id, leadEmail, lead.company_name || "", lead.contact_name || "", msgId, subject)
          .run();
        console.warn(`[Email Agent] Failed to send to ${leadEmail}`);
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
    smtp_configured: Boolean(env.RESEND_API_KEY || (env.SMTP_HOST && env.SMTP_EMAIL && env.SMTP_PASSWORD)),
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
  if (!env.RESEND_API_KEY && (!env.SMTP_HOST || !env.SMTP_EMAIL || !env.SMTP_PASSWORD)) {
    return { error: "Email provider not configured (Resend or SMTP required)" };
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

  const senderEmail = env.RESEND_FROM_EMAIL || env.SMTP_EMAIL || "reply@zuxxis.in";
  const domain = senderEmail.includes("@") ? senderEmail.split("@")[1] : "zuxxis.in";
  const msgId = generateMessageId(domain);
  const emailSubject = (env.EMAIL_SUBJECT || "Quick question about {company_name}").replace(
    "{company_name}",
    lead.company_name || "your company"
  );

  // Generate plain text email (no HTML = lands in Primary inbox)
  const textBody = generateOutreachEmail(lead);

  const success = await sendEmailSMTP(env, leadEmail, emailSubject, textBody, msgId);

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

  return { error: `Send failed to ${leadEmail}` };
}
