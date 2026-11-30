// ─── Shared TypeScript Interfaces & Constants ────────────────────────────────

export interface Lead {
  id?: number;
  source_url: string;
  company_name: string;
  contact_name: string;
  email: string;
  phone: string;
  website: string;
  website_status?: string;
  domain?: string;
  address: string;
  linkedin: string;
  twitter: string;
  instagram: string;
  facebook: string;
  score?: number;
  source_prompt?: string;
  raw_json?: string;
  email_sent_at?: string;
  created_at?: string;
}

export interface ParsedLeadData {
  company_name: string;
  contact_name: string;
  email: string;
  phone: string;
  website: string;
  address: string;
  social_media_links: SocialLinks;
}

export interface SocialLinks {
  linkedin: string;
  twitter: string;
  instagram: string;
  facebook: string;
}

export interface AppSettings {
  schedule_enabled: boolean;
  schedule_time: string;
  cron_expression: string;
  schedule_query: string;
  daily_target: number;
  auto_email_send: boolean;
  email_delay_seconds: number;
  last_run_key: string;
  last_run_date: string;
  smtp_email: string;
}

export interface EmailCampaign {
  id: number;
  lead_id: number;
  lead_email: string;
  company_name: string;
  contact_name: string;
  message_id: string;
  subject: string;
  status: string;
  sent_at: string;
  reply_detected_at?: string;
  reply_snippet?: string;
}

export interface SSEEvent {
  type: "log" | "lead" | "done" | "error";
  message?: string;
  data?: Lead;
  valid_count?: number;
}

export interface PromptIntent {
  raw_prompt: string;
  niche: string;
  location: string;
  no_website_intent: boolean;
  justdial_intent: boolean;
  maps_intent: boolean;
  synthesized_queries: string[];
}

// ─── Constants ───────────────────────────────────────────────────────────────

export const FIELDNAMES = [
  "source_url",
  "company_name",
  "contact_name",
  "email",
  "phone",
  "website",
  "website_status",
  "address",
  "linkedin",
  "twitter",
  "instagram",
  "facebook",
  "raw_json",
] as const;

export const EXCLUDE_DOMAINS = new Set([
  // Social media & search engines
  "linkedin.com", "facebook.com", "twitter.com", "x.com", "instagram.com", "wikipedia.org",
  "indeed.com", "glassdoor.com", "youtube.com", "upwork.com", "fiverr.com", "google.com",
  "yahoo.com", "bing.com", "duckduckgo.com", "github.com", "microsoft.com", "apple.com",
  "stackoverflow.com", "adobe.com", "amazon.com", "quora.com", "reddit.com", "medium.com",
  "whatsapp.com", "telegram.org", "t.me", "wa.me", "discord.com", "slack.com", "zoom.us",
  "softonic.com", "cnet.com", "sourceforge.net", "github.io", "gitlab.com",
  "timeanddate.com", "24timezones.com", "timeandcalendars.com", "clock.zone", "timezone.com",
  "worldtimebuddy.com", "calendar.com", "wiktionary.org", "cambridge.org", "merriam-webster.com",
  "dictionary.com", "archive.org", "schema.org", "w3.org", "cloudflare.com", "fastly.com",
  "coursera.org", "udemy.com", "edx.org", "sentry.io", "ingest.sentry.io", "pinterest.com",
  "tiktok.com", "gov.in", "cbse.gov.in", "wixpress.com", "shopify.com", "wordpress.com",

  // Lead scraping platforms & directories (never scrape the scraping platform itself)
  "signalhire.com", "rocketreach.co", "zoominfo.com", "lusha.com", "apollo.io", "hunter.io",
  "contactout.com", "swordfish.ai", "kaspr.io", "seamless.ai", "lead411.com", "upcall.com",
  "leadfeeder.com", "cognism.com", "aeroleads.com", "skrapp.io", "anymailfinder.com",
  "clearbit.com", "voilanorbert.com", "findthatlead.com", "snov.io", "crunchbase.com",

  // Tech tutorial & gadget blogs (where code examples like username@website.com live)
  "makeuseof.com", "technobezz.com", "geekrewind.com", "theverge.com", "cnet.com", "zdnet.com",
  "techcrunch.com", "mashable.com", "wired.com", "engadget.com", "gizmodo.com", "lifehacker.com",
  "tomshardware.com", "digitaltrends.com", "pcmag.com", "howtogeek.com",

  // Recipe & media conglomerates (where generic role inboxes like tpwkitchen live)
  "hearst.com", "thepioneerwoman.com", "bettycrocker.com", "allrecipes.com", "foodnetwork.com",
  "thescramble.com", "epicurious.com", "delish.com", "tasteofhome.com", "taste.com.au",
  "goodhousekeeping.com", "marthastewart.com",

  // Mega-cap enterprise corporations & consumer apps (Targeting normal CEOs / SMBs, NOT unreachable conglomerates or apps)
  "netflix.com", "amazon.com", "apple.com", "microsoft.com", "google.com", "meta.com",
  "alphabet.com", "tesla.com", "walmart.com", "target.com", "costco.com", "homedepot.com",
  "bechtel.com", "fluor.com", "aecom.com", "cbre.com", "jll.com", "cushmanwakefield.com",
  "hcahealthcare.com", "tenethealth.com", "boeing.com", "lockheedmartin.com", "att.com", "verizon.com",
  "jpmorgan.com", "bankofamerica.com", "wellsfargo.com", "citigroup.com", "goldmansachs.com",
  "fotmob.com", "online-stopwatch.com", "apartostudent.com", "uber.com", "airbnb.com", "spotify.com",

  // News media publishers & government portals (never scrape news/press as business leads)
  "theguardian.com", "reuters.com", "apnews.com", "washingtonpost.com", "nytimes.com", "wsj.com",
  "thehill.com", "politico.com", "bbc.com", "bbc.co.uk", "cnn.com", "foxnews.com", "cnbc.com",
  "bloomberg.com", "forbes.com", "businessinsider.com", "usatoday.com", "nbcnews.com", "cbsnews.com",
  "abcnews.go.com", "huffpost.com", "whitehouse.gov", "senate.gov", "house.gov",

  // Q&A, Chinese search, and news platforms
  "zhihu.com", "baidu.com", "chongbuluo.com", "weibo.com", "tieba.baidu.com", "bhaskar.com",
  "bhaskarenglish.in", "freepressjournal.in", "ndtv.com", "indiatimes.com", "hindustantimes.com",

  // Local directory and aggregator platforms (should not be crawled as business websites)
  "yelp.com", "yellowpages.com", "bbb.org", "angi.com", "thumbtack.com", "mapquest.com",
  "superpages.com", "dexknows.com", "manta.com", "citysearch.com",

  // Sports scores, fantasy, betting & gaming platforms
  "sports-reference.com", "cfb-scores.com", "draftedge.com", "scoresandodds.com",
  "flashscore.com", "nhl.com", "nba.com", "mlb.com", "espn.com", "cbssports.com",
  "oddsshark.com", "covers.com", "actionnetwork.com", "rotowire.com", "bleacherreport.com",
  "livescore.com", "sofascore.com", "cloud.microsoft"
]);

export function isExcludedDomain(domain: string): boolean {
  if (!domain) return false;
  const d = domain.toLowerCase().trim().replace(/^www\./, "");
  for (const ex of EXCLUDE_DOMAINS) {
    if (d === ex || d.endsWith("." + ex)) {
      return true;
    }
  }
  return false;
}

export const MEGA_ENTERPRISE_NAMES = new Set([
  "netflix", "amazon", "apple", "microsoft", "google", "meta", "facebook", "tesla",
  "walmart", "target", "costco", "home depot", "bechtel", "fluor", "aecom", "cbre",
  "jll", "cushman & wakefield", "cushman wakefield", "hca healthcare", "tenet healthcare",
  "boeing", "lockheed martin", "at&t", "verizon", "jpmorgan", "bank of america", "wells fargo"
]);

export const DIRECTORY_DOMAINS = new Set([
  "justdial.com", "sulekha.com", "yellowpages.com", "yellowpages.co.in",
  "yelp.com", "indiamart.com", "tradeindia.com", "bark.com", "thumbtack.com", "tripadvisor.com",
  "signalhire.com", "rocketreach.co", "zoominfo.com", "lusha.com", "apollo.io",
]);

export const LISTICLE_INVALID_PATTERNS = [
  /\bchecking\s+your\b/i,
  /\bjust\s+a\s+moment\b/i,
  /\b403\s+forbidden\b/i,
  /\baccess\s+denied\b/i,
  /\battention\s+required\b/i,
  /\bcloudflare\b/i,
];

export const TARGET_ROTATION_CITIES = [
  { city: "New York", country: "USA" },
  { city: "London", country: "UK" },
  { city: "Toronto", country: "Canada" },
  { city: "Sydney", country: "Australia" },
  { city: "Dubai", country: "UAE" },
  { city: "Berlin", country: "Germany" },
  { city: "Singapore", country: "Singapore" },
  { city: "Mumbai", country: "India" },
  { city: "Chicago", country: "USA" },
  { city: "Austin", country: "USA" },
];

export const DEFAULT_SETTINGS: AppSettings = {
  schedule_enabled: true,
  schedule_time: "09:00",
  cron_expression: "0 9 * * *",
  schedule_query: "real estate agents in Gurgaon without website",
  daily_target: 100,
  auto_email_send: true,
  email_delay_seconds: 300,
  last_run_key: "",
  last_run_date: "",
  smtp_email: "reply@zuxxis.in",
};
