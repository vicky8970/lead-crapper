// ─── LeadScraper AI — Cloudflare Worker Entry Point ──────────────────────────
// Hono web framework serving REST API endpoints + SSE live streaming
// Direct port of Python FastAPI app.py routes to Cloudflare Workers

import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { secureHeaders } from "hono/secure-headers";
import type { Env } from "../env.d";
import { FIELDNAMES } from "./types";
import { sanitizeString, validateEmailStr, loadSettings, saveSettings } from "./utils";
import { getAllLeads, searchLeads, getLeadMetrics, clearAllLeads, generateLeadsCSV, insertLead, saveConsultation } from "./db";
import { sendConsultationNotification } from "./resend";
import { scrapePipeline, runAutonomousScrapeJob } from "./scraper";
import {
  getAgentStatus,
  getCampaigns,
  getNewReplies,
  manuallySendToLead,
  generateOutreachEmail,
  sendEmailSMTP,
  processEmailSendBatch,
} from "./email-agent";
import { handleScheduled } from "./scheduled";

// ─── App Initialization ─────────────────────────────────────────────────────

type HonoEnv = { Bindings: Env };

const app = new Hono<HonoEnv>();

// ─── Middleware ──────────────────────────────────────────────────────────────

app.use(
  "*",
  cors({
    origin: (origin) => origin || "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Requested-With"],
    maxAge: 86400,
  })
);

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdn.jsdelivr.net"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdn.jsdelivr.net"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "https:"],
    },
    strictTransportSecurity: "max-age=63072000; includeSubDomains; preload",
    xFrameOptions: "DENY",
    xContentTypeOptions: "nosniff",
    referrerPolicy: "strict-origin-when-cross-origin",
  })
);

// Rate limiting middleware (in-memory per-isolate, basic protection)
const rateLimitStore = new Map<string, number[]>();

app.use("/api/*", async (c, next) => {
  const clientIp = c.req.header("cf-connecting-ip") || "127.0.0.1";
  const now = Date.now();
  const windowMs = 60_000;
  const path = new URL(c.req.url).pathname;

  let history = rateLimitStore.get(clientIp) || [];
  history = history.filter((t) => t > now - windowMs);

  const isTrigger = ["/api/email/send-now", "/api/clear", "/api/auto-scrape/trigger-now"].includes(path);
  const maxAllowed = isTrigger ? 15 : 120;

  if (history.length >= maxAllowed) {
    return c.json(
      { status: "error", message: "Rate limit exceeded. Please wait a minute before retrying." },
      429
    );
  }

  history.push(now);
  rateLimitStore.set(clientIp, history);

  await next();
});

// ─── Dashboard Root ─────────────────────────────────────────────────────────

// The dashboard HTML is served via Cloudflare Pages static assets (./public/index.html)
// This fallback route handles the SPA root if assets are not configured
app.get("/", (c) => {
  return c.redirect("/index.html");
});

// ─── Lead API Endpoints ─────────────────────────────────────────────────────

app.get("/api/leads", async (c) => {
  const query = sanitizeString(c.req.query("q"), 100);
  const leads = query ? await searchLeads(c.env.DB, query) : await getAllLeads(c.env.DB);
  return c.json({ count: leads.length, leads });
});

// ─── Consultation Booking Endpoint ──────────────────────────────────────────

app.post("/api/consultation", async (c) => {
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ status: "error", message: "Invalid JSON payload" }, 400);
  }

  const name = sanitizeString(body.name || "", 100);
  const whatsapp = sanitizeString(body.whatsapp || "", 50);

  if (!name || !whatsapp) {
    return c.json(
      { status: "error", message: "Both Name and WhatsApp number are required." },
      400
    );
  }

  try {
    // 1. Save to D1 database (both consultations table and leads table)
    const dbResult = await saveConsultation(c.env.DB, name, whatsapp);

    // 2. Dispatch email notification to personal email via Resend
    let emailResult = { success: false };
    try {
      emailResult = await sendConsultationNotification(c.env, { name, whatsapp });
    } catch (emailErr) {
      console.error("[Consultation Notification Email Error]", emailErr);
    }

    return c.json({
      status: "success",
      message: "Consultation booked successfully. Notification dispatched.",
      id: dbResult.id,
      email_sent: emailResult.success,
    });
  } catch (err: any) {
    console.error("[Consultation Booking Error]", err);
    return c.json(
      { status: "error", message: err?.message || "Failed to save consultation" },
      500
    );
  }
});



app.get("/api/leads/metrics", async (c) => {
  const metrics = await getLeadMetrics(c.env.DB);
  return c.json(metrics);
});

app.get("/api/download/csv", async (c) => {
  const csv = await generateLeadsCSV(c.env.DB);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv",
      "Content-Disposition": 'attachment; filename="leads.csv"',
    },
  });
});

app.post("/api/clear", async (c) => {
  let confirm = false;
  try {
    const body = await c.req.json();
    confirm = body.confirm === true || body.confirm === "true";
  } catch {
    confirm = c.req.query("confirm") === "true";
  }

  if (!confirm) {
    return c.json(
      { status: "error", message: "Confirmation parameter 'confirm=true' is required to clear lead files." },
      400
    );
  }

  const result = await clearAllLeads(c.env.DB);
  return c.json({ status: "success", ...result });
});

// ─── Scrape & SSE Streaming Endpoints ───────────────────────────────────────

app.get("/api/scrape/stream", async (c) => {
  const rawPrompt = sanitizeString(c.req.query("prompt"), 300);
  const city = sanitizeString(c.req.query("city"), 100);
  const country = sanitizeString(c.req.query("country"), 100);
  const industry = sanitizeString(c.req.query("industry"), 150);
  let targetCount = parseInt(c.req.query("target_count") || "100", 10);
  targetCount = Math.max(1, Math.min(isNaN(targetCount) ? 100 : targetCount, 500));

  // Determine final search prompt
  let userPrompt: string;
  if (rawPrompt && rawPrompt.trim()) {
    userPrompt = rawPrompt.trim();
  } else {
    const c2 = (city || "New York").trim();
    const co = (country || "USA").trim();
    const ind = (industry || "Software Development Companies").trim();
    userPrompt = `${ind} in ${c2}, ${co}`;
  }

  return streamSSE(c, async (stream) => {
    const pipeline = scrapePipeline(userPrompt, c.env, targetCount);

    for await (const event of pipeline) {
      await stream.writeSSE({
        data: JSON.stringify(event),
      });
    }
  });
});

app.post("/api/scrape/stop", async (c) => {
  // In serverless, there's no persistent process to stop.
  // The client should close the SSE connection to stop receiving events.
  return c.json({ status: "stopped", message: "Close the SSE connection to stop the scrape." });
});

// ─── Email Agent Endpoints ──────────────────────────────────────────────────

app.get("/api/email/status", async (c) => {
  const status = await getAgentStatus(c.env);
  return c.json(status);
});

app.get("/api/email/campaigns", async (c) => {
  const limit = parseInt(c.req.query("limit") || "100", 10);
  const campaigns = await getCampaigns(c.env, limit);
  return c.json({ campaigns });
});

app.get("/api/email/replies/new", async (c) => {
  const replies = await getNewReplies(c.env);
  return c.json(replies);
});

app.post("/api/email/send-now", async (c) => {
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const leadEmail = sanitizeString(body.lead_email, 150);
  if (!leadEmail || !validateEmailStr(leadEmail)) {
    return c.json({ error: "Valid lead_email format is required" }, 400);
  }

  const result = await manuallySendToLead(c.env, leadEmail);
  return c.json(result);
});

app.post("/api/email/test-send", async (c) => {
  let body: any = {};
  try {
    body = await c.req.json();
  } catch {}
  const targetEmail = sanitizeString(body.to || c.env.NOTIFY_EMAIL || "vicky04804@gmail.com", 150);
  if (!targetEmail || !validateEmailStr(targetEmail)) {
    return c.json({ error: "Valid recipient email is required" }, 400);
  }

  const textBody = generateOutreachEmail({
    contact_name: body.contact_name || "Vicky",
    company_name: body.company_name || "your company",
  });

  const subject = (c.env.EMAIL_SUBJECT || "Quick question about {company_name}").replace(
    "{company_name}",
    body.company_name || "your company"
  );

  const domain = (c.env.RESEND_FROM_EMAIL || "reply@zuxxis.in").split("@")[1] || "zuxxis.in";
  const msgId = `<test.${Date.now()}@${domain}>`;

  const success = await sendEmailSMTP(c.env, targetEmail, subject, textBody, msgId);
  return c.json({
    success,
    recipient: targetEmail,
    subject,
    message: success ? `Test email sent successfully to ${targetEmail}` : "Failed to send email"
  });
});

app.post("/api/email/pause", async (c) => {
  // In serverless, pause is handled by updating a setting
  await saveSettings(c.env.DB, { ...(await loadSettings(c.env.DB)), auto_email_send: false });
  return c.json({ status: "paused" });
});

app.post("/api/email/resume", async (c) => {
  await saveSettings(c.env.DB, { ...(await loadSettings(c.env.DB)), auto_email_send: true });
  return c.json({ status: "resumed", message: "Auto email send enabled. Cron will process 5 emails every 5 minutes." });
});

// ─── Force drain email queue (sends up to 20 emails immediately on demand) ──
app.post("/api/email/drain-queue", async (c) => {
  const settings = await loadSettings(c.env.DB);
  if (!settings.auto_email_send) {
    return c.json({ error: "Auto email send is disabled. Enable it first via /api/email/resume" }, 403);
  }

  let body: any = {};
  try { body = await c.req.json(); } catch {}
  const batchSize = Math.min(parseInt(body.batch_size || "20", 10), 50);

  c.executionCtx.waitUntil(
    processEmailSendBatch(c.env, batchSize)
      .then((count) => {
        console.log(`[Drain] Dispatched ${count} emails (batch=${batchSize}).`);
      })
      .catch((e) => {
        console.error("[Drain] Error:", e);
      })
  );

  return c.json({
    status: "draining",
    message: `Dispatching up to ${batchSize} emails from the queue now. Check /api/email/status for progress.`,
    batch_size: batchSize,
  });
});

// ─── Cleanup invalid email suppression records and purge fake emails ────────
app.all("/api/email/cleanup", async (c) => {
  try {
    // 1. Clear emails in leads that were marked invalid or failed
    const updateRes = await c.env.DB.prepare(`
      UPDATE leads 
      SET email = NULL 
      WHERE email IN (
        SELECT lead_email FROM email_campaigns 
        WHERE status IN ('invalid_mailbox', 'invalid_domain', 'failed')
      )
      OR email LIKE '%bptp.com%' 
      OR email LIKE '%habitatrealty.in%' 
      OR email LIKE '%urbanestates.co.in%' 
      OR email LIKE '%apexadvisors.in%' 
      OR email LIKE '%karimhoteldelhi.com%'
    `).run();

    // 2. Delete non-sent suppression rows from email_campaigns
    const deleteRes = await c.env.DB.prepare(`
      DELETE FROM email_campaigns 
      WHERE status IN ('invalid_mailbox', 'invalid_domain', 'failed')
    `).run();

    return c.json({
      status: "success",
      purged_campaign_rows: deleteRes.meta?.changes ?? 0,
      cleared_leads: updateRes.meta?.changes ?? 0,
      message: "Successfully cleaned invalid/failed email campaign rows and purged fake emails from leads."
    });
  } catch (err: any) {
    return c.json({ status: "error", error: err?.message || String(err) }, 500);
  }
});

// ─── Auto Scraper Endpoints ─────────────────────────────────────────────────

app.get("/api/auto-scrape/status", async (c) => {
  const settings = await loadSettings(c.env.DB);
  return c.json({
    status: "idle",
    enabled: settings.schedule_enabled,
    is_running: false,
    schedule_time: settings.schedule_time,
    schedule_query: settings.schedule_query,
    target_goal: settings.daily_target,
    last_run: settings.last_run_date,
    next_run: settings.schedule_enabled ? `Daily at ${settings.schedule_time}` : "Scheduler Stopped",
    last_log: "Autonomous Daily Scraper Engine Ready",
  });
});

app.post("/api/auto-scrape/toggle", async (c) => {
  const settings = await loadSettings(c.env.DB);
  settings.schedule_enabled = !settings.schedule_enabled;
  await saveSettings(c.env.DB, settings);
  return c.json({ status: "updated", enabled: settings.schedule_enabled });
});

app.post("/api/auto-scrape/trigger-now", async (c) => {
  const settings = await loadSettings(c.env.DB);
  // Use ctx.waitUntil to run in the background
  c.executionCtx.waitUntil(
    runAutonomousScrapeJob(c.env, settings.schedule_query, settings.daily_target)
  );
  return c.json({ status: "triggered", message: "Autonomous lead scrape job started." });
});

// ─── Settings Endpoints ─────────────────────────────────────────────────────

app.get("/api/settings", async (c) => {
  const settings = await loadSettings(c.env.DB);
  return c.json({ ...settings, auto_scrape_running: false });
});

app.post("/api/settings", async (c) => {
  let data: any;
  try {
    data = await c.req.json();
  } catch {
    return c.json({ status: "error", message: "Invalid JSON payload" }, 400);
  }

  const settings = await loadSettings(c.env.DB);

  if ("schedule_enabled" in data) {
    settings.schedule_enabled = Boolean(data.schedule_enabled);
  }
  if ("schedule_time" in data) {
    const newTime = sanitizeString(String(data.schedule_time), 10);
    if (/^\d{1,2}:\d{2}$/.test(newTime)) {
      if (settings.schedule_time !== newTime) {
        settings.last_run_key = "";
      }
      settings.schedule_time = newTime;
      const [h, m] = newTime.split(":").map(Number);
      settings.cron_expression = `${m} ${h} * * *`;
    }
  }
  if ("schedule_query" in data) {
    settings.schedule_query = sanitizeString(String(data.schedule_query), 300);
  }
  if ("daily_target" in data) {
    const target = parseInt(data.daily_target, 10);
    if (!isNaN(target)) settings.daily_target = Math.max(1, Math.min(target, 1000));
  }
  if ("auto_email_send" in data) {
    settings.auto_email_send = Boolean(data.auto_email_send);
  }
  if ("email_delay_seconds" in data) {
    const delay = parseInt(data.email_delay_seconds, 10);
    if (!isNaN(delay)) settings.email_delay_seconds = Math.max(10, Math.min(delay, 86400));
  }

  await saveSettings(c.env.DB, settings);
  return c.json({ status: "success", message: "Settings updated successfully!", settings });
});

// ─── Scheduler Control Endpoints ────────────────────────────────────────────

app.post("/api/scheduler/stop", async (c) => {
  const settings = await loadSettings(c.env.DB);
  settings.schedule_enabled = false;
  await saveSettings(c.env.DB, settings);
  return c.json({
    status: "stopped",
    message: "Automated daily scheduler stopped.",
    schedule_enabled: false,
  });
});

app.post("/api/scheduler/start", async (c) => {
  const settings = await loadSettings(c.env.DB);
  settings.schedule_enabled = true;
  await saveSettings(c.env.DB, settings);
  return c.json({
    status: "started",
    message: "Automated daily scheduler activated.",
    schedule_enabled: true,
  });
});

app.post("/api/scheduler/test-now", async (c) => {
  const settings = await loadSettings(c.env.DB);
  c.executionCtx.waitUntil(
    runAutonomousScrapeJob(c.env, settings.schedule_query, settings.daily_target)
  );
  return c.json({
    status: "triggered",
    message: `Test run started for query: '${settings.schedule_query}'`,
  });
});

// ─── Global Error Handler ───────────────────────────────────────────────────

app.onError((err, c) => {
  console.error("[Server Error]", err);
  return c.json({ status: "error", message: "An internal server error occurred." }, 500);
});

// ─── Cloudflare Worker Export ───────────────────────────────────────────────

export default {
  fetch: app.fetch,
  scheduled: handleScheduled,
};
