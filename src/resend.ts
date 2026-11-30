// ─── Resend API Email Dispatcher ───────────────────────────────────────────
// Reliable email delivery via Resend API (https://resend.com)
// Replaces legacy Gmail SMTP with verified domain reply@zuxxis.in

import type { Env } from "../env.d";

export interface SendEmailOptions {
  apiKey?: string;
  from?: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
}

export interface SendEmailResult {
  success: boolean;
  id?: string;
  error?: string;
}

/**
 * Send an email using Resend REST API.
 */
export async function sendViaResend(
  env: Env,
  options: {
    to: string | string[];
    subject: string;
    html?: string;
    text?: string;
    from?: string;
    reply_to?: string | string[];
  }
): Promise<SendEmailResult> {
  const apiKey = env.RESEND_API_KEY || "re_e42zAwjS_82FJGhtGv991pGWAJFCu4YPD";
  const defaultFrom = env.RESEND_FROM_EMAIL || "reply@zuxxis.in";
  const rawFrom = options.from || defaultFrom;
  const from = rawFrom.includes("<") ? rawFrom : `Zuxxis <${rawFrom}>`;
  const to = Array.isArray(options.to) ? options.to : [options.to];
  const replyTo = options.reply_to || env.NOTIFY_EMAIL || "vicky04804@gmail.com";

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to,
        reply_to: replyTo,
        subject: options.subject,
        ...(options.html ? { html: options.html } : {}),
        ...(options.text ? { text: options.text } : {}),
      }),
    });

    const data: any = await res.json();

    if (!res.ok) {
      const errMsg = data?.message || data?.error || `HTTP ${res.status}`;
      console.error("[Resend Error]", errMsg);
      return { success: false, error: errMsg };
    }

    console.log(`[Resend Success] Email sent. Message ID: ${data?.id}`);
    return { success: true, id: data?.id };
  } catch (err: any) {
    console.error("[Resend Exception]", err);
    return { success: false, error: err?.message || "Failed to send email via Resend" };
  }
}

/**
 * Send notification to personal email when a prospect/client replies to an outreach email.
 */
export async function sendClientReplyNotification(
  env: Env,
  data: {
    leadEmail: string;
    companyName?: string;
    contactName?: string;
    subject?: string;
    bodyPreview?: string;
  }
): Promise<SendEmailResult> {
  const notifyEmail = env.NOTIFY_EMAIL || "vicky04804@gmail.com";
  const comp = data.companyName || "Client";
  const name = data.contactName || data.leadEmail;
  const sub = data.subject || "Outreach Response";
  const bodyText = data.bodyPreview || "(No message body)";

  const nowFormatted = new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const emailSubject = `🔥 HOT LEAD REPLY: ${comp} (${data.leadEmail}) — "${sub}"`;

  const html = `
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #F4F6F8; margin: 0; padding: 20px; color: #0F172A; }
  .card { max-width: 580px; margin: 0 auto; background: #FFFFFF; border-radius: 14px; padding: 32px; border: 1px solid #E2E8F0; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
  .badge { display: inline-block; background: #DCFCE7; color: #166534; font-size: 12px; font-weight: bold; padding: 4px 10px; border-radius: 6px; text-transform: uppercase; }
  h1 { font-size: 20px; margin: 14px 0 6px 0; color: #0F172A; }
  p { margin: 0 0 16px 0; font-size: 14px; color: #475569; }
  .box { background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px; padding: 18px 20px; margin: 18px 0; font-size: 14px; }
  .row { margin-bottom: 10px; }
  .row:last-child { margin-bottom: 0; }
  .label { font-weight: 600; color: #64748B; font-size: 12px; display: block; text-transform: uppercase; margin-bottom: 2px; }
  .val { font-weight: 700; color: #0F172A; font-size: 15px; }
  .message-content { background: #FFFFFF; border: 1px solid #CBD5E1; border-left: 4px solid #378ADD; border-radius: 6px; padding: 14px; margin-top: 10px; font-size: 14px; color: #1E293B; white-space: pre-wrap; font-family: inherit; }
  .btn { display: inline-block; background: #378ADD; color: #FFFFFF !important; text-decoration: none; font-weight: bold; font-size: 14px; padding: 12px 24px; border-radius: 8px; box-shadow: 0 2px 8px rgba(55,138,221,0.3); }
  .footer { margin-top: 24px; font-size: 12px; color: #94A3B8; text-align: center; }
</style>
</head>
<body>
  <div class="card">
    <span class="badge">🔥 Lead Response Alert</span>
    <h1>New Client Response Received!</h1>
    <p>A business decision-maker has replied to your cold outreach campaign.</p>

    <div class="box">
      <div class="row">
        <span class="label">Company</span>
        <span class="val">${escapeHtml(comp)}</span>
      </div>
      <div class="row" style="margin-top: 10px;">
        <span class="label">Contact</span>
        <span class="val">${escapeHtml(name)} &lt;${escapeHtml(data.leadEmail)}&gt;</span>
      </div>
      <div class="row" style="margin-top: 10px;">
        <span class="label">Subject</span>
        <span class="val">${escapeHtml(sub)}</span>
      </div>
      <div class="row" style="margin-top: 10px;">
        <span class="label">Time</span>
        <span class="val" style="font-weight: 500; font-size: 13px; color: #64748B;">${nowFormatted} IST</span>
      </div>
      <div class="row" style="margin-top: 14px;">
        <span class="label">Reply Content</span>
        <div class="message-content">${escapeHtml(bodyText)}</div>
      </div>
    </div>

    <div style="text-align: center; margin: 24px 0 10px 0;">
      <a href="mailto:${encodeURIComponent(data.leadEmail)}?subject=${encodeURIComponent(sub.startsWith("Re:") ? sub : "Re: " + sub)}" class="btn">
        Reply to Client Now &rarr;
      </a>
    </div>

    <div class="footer">
      Zuxxis Autonomous Outreach Engine &middot; Logged in D1 Database
    </div>
  </div>
</body>
</html>
  `;

  return sendViaResend(env, {
    to: notifyEmail,
    subject: emailSubject,
    html,
    text: `New Client Reply!\nCompany: ${comp}\nFrom: ${name} <${data.leadEmail}>\nSubject: ${sub}\nTime: ${nowFormatted}\n\nMessage:\n${bodyText}\n\nReply directly to: ${data.leadEmail}`,
  });
}

/**
 * Send notification to personal email when a client books a consultation.
 */
export async function sendConsultationNotification(
  env: Env,
  booking: { name: string; whatsapp: string }
): Promise<SendEmailResult> {
  const notifyEmail = env.NOTIFY_EMAIL || "vicky04804@gmail.com";
  const cleanPhone = (booking.whatsapp || "").replace(/[^\d+]/g, "").replace(/^\+/, "");
  const waChatUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(
    `Hi ${booking.name}, thank you for requesting a free consultation with Zuxxis! We are ready to discuss your project.`
  )}`;

  const nowFormatted = new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const subject = `🔔 New Free Consultation Booking: ${booking.name} (${booking.whatsapp})`;

  const html = `
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #F4F6F8; margin: 0; padding: 24px; color: #0F172A; }
  .card { max-width: 540px; margin: 0 auto; background: #FFFFFF; border-radius: 14px; padding: 32px; box-shadow: 0 4px 16px rgba(0,0,0,0.06); border: 1px solid #E2E8F0; }
  .badge { display: inline-block; background: #FEF3C7; color: #92400E; font-size: 12px; font-weight: bold; padding: 4px 10px; border-radius: 6px; text-transform: uppercase; margin-bottom: 12px; }
  h1 { font-size: 22px; margin: 0 0 8px 0; color: #0F172A; }
  p { margin: 0 0 16px 0; font-size: 14px; color: #475569; line-height: 22px; }
  .details-box { background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px; padding: 18px 20px; margin: 20px 0; }
  .detail-row { margin-bottom: 12px; font-size: 15px; }
  .detail-row:last-child { margin-bottom: 0; }
  .label { font-weight: 600; color: #64748B; font-size: 13px; display: block; margin-bottom: 2px; }
  .val { font-weight: 700; color: #0F172A; font-size: 16px; }
  .btn-whatsapp { display: inline-block; background: #25D366; color: #FFFFFF !important; text-decoration: none; font-weight: bold; font-size: 15px; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(37,211,102,0.3); }
  .footer { margin-top: 24px; font-size: 12px; color: #94A3B8; text-align: center; }
</style>
</head>
<body>
  <div class="card">
    <span class="badge">New Lead Alert</span>
    <h1>New Consultation Request!</h1>
    <p>A client has just submitted the "Book a free consultation" form on your website/email template.</p>

    <div class="details-box">
      <div class="detail-row">
        <span class="label">CLIENT NAME</span>
        <span class="val">${escapeHtml(booking.name)}</span>
      </div>
      <div class="detail-row" style="margin-top: 14px;">
        <span class="label">WHATSAPP NUMBER</span>
        <span class="val">${escapeHtml(booking.whatsapp)}</span>
      </div>
      <div class="detail-row" style="margin-top: 14px;">
        <span class="label">SUBMITTED AT</span>
        <span class="val" style="font-weight: 500; font-size: 14px; color: #334155;">${nowFormatted} IST</span>
      </div>
    </div>

    <div style="text-align: center; margin: 26px 0 10px 0;">
      <a href="${waChatUrl}" target="_blank" class="btn-whatsapp">
        Chat with Client on WhatsApp &rarr;
      </a>
    </div>

    <div class="footer">
      Zuxxis Lead Automation Engine &middot; Sent via Resend from <strong>${env.RESEND_FROM_EMAIL || "reply@zuxxis.in"}</strong>
    </div>
  </div>
</body>
</html>
  `;

  return sendViaResend(env, {
    to: notifyEmail,
    subject,
    html,
    text: `New Consultation Request!\nName: ${booking.name}\nWhatsApp: ${booking.whatsapp}\nTime: ${nowFormatted}\nChat: ${waChatUrl}`,
  });
}

function escapeHtml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
