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
  }
): Promise<SendEmailResult> {
  const apiKey = env.RESEND_API_KEY || "re_e42zAwjS_82FJGhtGv991pGWAJFCu4YPD";
  const defaultFrom = env.RESEND_FROM_EMAIL || "reply@zuxxis.in";
  const rawFrom = options.from || defaultFrom;
  const from = rawFrom.includes("<") ? rawFrom : `Zuxxis <${rawFrom}>`;
  const to = Array.isArray(options.to) ? options.to : [options.to];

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
