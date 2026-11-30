// ─── Scheduled Cron Trigger Handler ──────────────────────────────────────────
// Handles Cloudflare Cron Triggers for:
//   1. Daily autonomous lead scraping
//   2. Email outreach batch sending
// Replaces Python's while True loops (daily_scraper_loop, email_sender_loop)

import type { Env } from "../env.d";
import { loadSettings, saveSettings, format12hTime } from "./utils";
import { runAutonomousScrapeJob } from "./scraper";
import { processEmailSendBatch } from "./email-agent";

// Cloudflare Worker scheduled event handler.
// Called automatically by Cloudflare Cron Triggers defined in wrangler.jsonc.
// Runs every 5 minutes to check:
//   1. Whether the daily scrape should be triggered (based on schedule_time setting)
//   2. Whether outreach emails should be sent (if auto_email_send is enabled)
export async function handleScheduled(
  event: ScheduledEvent,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  console.log(`[Cron] Triggered at ${new Date(event.scheduledTime).toISOString()}`);

  const settings = await loadSettings(env.DB);

  // ─── Job 1: Daily Autonomous Scraper ──────────────────────────────────
  if (settings.schedule_enabled) {
    const now = new Date(event.scheduledTime);
    const nowTime = `${now.getUTCHours().toString().padStart(2, "0")}:${now
      .getUTCMinutes()
      .toString()
      .padStart(2, "0")}`;

    const todayDate = now.toISOString().split("T")[0];
    const schedTime = settings.schedule_time || "09:00";
    const currentRunKey = `${todayDate}_${schedTime}`;

    // Check if we're within the schedule window
    const [schedH, schedM] = schedTime.split(":").map(Number);
    const nowSecs = now.getUTCHours() * 3600 + now.getUTCMinutes() * 60;
    const targetSecs = schedH * 3600 + schedM * 60;
    const diffSecs = nowSecs - targetSecs;

    // Trigger if within 5-minute grace window and not already run today
    if (
      (nowTime === schedTime || (diffSecs >= 0 && diffSecs < 300)) &&
      settings.last_run_key !== currentRunKey
    ) {
      console.log(
        `[Cron] SCHEDULE MATCHED! Triggering daily scrape at ${schedTime} (${format12hTime(schedTime)}) for: "${settings.schedule_query}"`
      );

      // Update last_run_key to prevent duplicate runs
      settings.last_run_key = currentRunKey;
      settings.last_run_date = todayDate;
      await saveSettings(env.DB, settings);

      // Run the scrape job using ctx.waitUntil for extended execution
      ctx.waitUntil(
        runAutonomousScrapeJob(env, settings.schedule_query, settings.daily_target)
          .then((result) => {
            console.log(`[Cron] Daily scrape completed. Collected ${result.collected} leads.`);
          })
          .catch((e) => {
            console.error("[Cron] Daily scrape error:", e);
          })
      );
    }
  }

  // ─── Job 2: Email Outreach Batch ──────────────────────────────────────
  // Send up to 5 emails per cron invocation (cron fires every 5 min).
  // This drains the queue at ~60 emails/hour instead of 12/hour.
  // Resend free tier allows 100 emails/day; paid tiers allow more.
  if (settings.auto_email_send) {
    const batchSize = settings.email_delay_seconds >= 300 ? 5 : 3; // throttle if delay is long
    ctx.waitUntil(
      processEmailSendBatch(env, batchSize)
        .then((count) => {
          if (count > 0) {
            console.log(`[Cron] Sent ${count} outreach email(s) (batch=${batchSize}).`);
          }
        })
        .catch((e) => {
          console.error("[Cron] Email send error:", e);
        })
    );
  }
}
