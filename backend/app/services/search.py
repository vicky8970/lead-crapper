from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.config import Settings
from app.services.discovery.bing import bing_html_search
from app.services.discovery.directories import duckduckgo_html_search
from app.services.discovery.serper import serper_search


@dataclass
class PromptIntent:
    raw_prompt: str
    niche: str
    location: str
    no_website_intent: bool = False
    justdial_intent: bool = False
    maps_intent: bool = False
    synthesized_queries: list[str] = field(default_factory=list)


# Abroad markets only — US / Israel / UK / UAE / CA / AU (no India default)
GLOBAL_CITIES = [
    "New York, USA",
    "Austin, USA",
    "Tel Aviv, Israel",
    "London, UK",
    "Dubai, UAE",
    "Toronto, Canada",
    "Sydney, Australia",
    "Berlin, Germany",
]

STOP_WORDS = {
    "needing", "need", "needs", "looking", "for", "website", "development",
    "outdated", "without", "with", "owner", "ceo", "president", "founder",
    "developer", "developers", "build", "builds", "hire", "hiring",
}


def interpret_lead_prompt(prompt: str, geo_priority: str = "global") -> PromptIntent:
    raw = (prompt or "").strip()
    lower = raw.lower()
    no_website = any(
        x in lower
        for x in (
            "no website",
            "without website",
            "outdated website",
            "needs website",
            "needing website",
            "need developer",
            "need a developer",
            "hire developer",
            "hire a developer",
            "website redesign",
            "build a website",
        )
    )
    justdial = any(x in lower for x in ("justdial", "sulekha", "indiamart", "india"))
    maps = "maps" in lower or "near me" in lower

    loc = ""
    m = re.search(
        r"\bin\s+([A-Za-z][A-Za-z\s]+(?:,\s*[A-Za-z\s]+)?)"
        r"(?=\s+(?:needing|need|needs|without|outdated|looking|owner|ceo|hire|hiring|$))",
        raw,
        re.I,
    )
    if not m:
        m = re.search(r"\bin\s+([A-Za-z][A-Za-z\s,]{1,60})$", raw, re.I)
    if m:
        loc = " ".join(w for w in m.group(1).strip().split() if w.lower() not in STOP_WORDS)
    niche = raw
    if m:
        niche = (raw[: m.start()] + raw[m.end() :]).strip(" ,-|")
    niche = re.sub(
        r"\b(needing|need|needs|without|outdated)\s+website\b",
        "",
        niche,
        flags=re.I,
    )
    niche = re.sub(
        r"\b(need|needs|needing|hire|hiring)\s+(a\s+)?(web\s+)?developers?\b",
        "",
        niche,
        flags=re.I,
    ).strip(" ,-|") or "small business"

    if "linkedin.com" in lower or "site:linkedin" in lower:
        niche = re.sub(r"site:\S+", "", niche, flags=re.I)
        niche = re.sub(r'["()]', " ", niche)
        niche = re.sub(r"\b(OR|AND|Owner|President|CEO|United States)\b", " ", niche, flags=re.I)
        niche = re.sub(r"\s+", " ", niche).strip() or "local businesses"
        if not loc:
            loc = "United States" if "united states" in lower else ("Dubai" if "dubai" in lower else "")
        no_website = True

    queries: list[str] = []
    if geo_priority == "global":
        base_locs = [loc] if loc else GLOBAL_CITIES[:4]
    else:
        base_locs = [loc] if loc else ["Mumbai, India", "Delhi, India", "Bengaluru, India"]

    # Abroad owner/founder queries — reach decision makers, not support desks
    for place in base_locs:
        queries.extend(
            [
                f'{niche} {place} ("Owner" OR "Founder" OR "CEO") email -site:.gov -site:.org',
                f'{niche} {place} "Founder & CEO" OR "Business Owner" contact@ OR "@" -india',
                f'{niche} {place} "need a website" OR "looking for a web developer" owner',
                f'{niche} {place} "hire a developer" OR "website redesign" founder',
                f'{niche} {place} "outdated website" OR "our website is old" contact email',
                f'site:linkedin.com/in ("Owner" OR "Founder" OR "CEO") {niche} {place}',
                f'{niche} {place} "team" OR "about" "founder" email -rfq -support -info',
            ]
        )
        if no_website:
            queries.append(f'{niche} {place} "no website" OR "coming soon" owner phone email')

    return PromptIntent(
        raw_prompt=raw,
        niche=niche,
        location=loc or (base_locs[0] if base_locs else ""),
        no_website_intent=no_website or True,  # default bias toward website-need prospects
        justdial_intent=justdial,
        maps_intent=maps,
        synthesized_queries=queries[:14],
    )


async def discover_search_targets(intent: PromptIntent, settings: Settings) -> list[dict]:
    targets: list[dict] = []
    gl = "us" if settings.geo_priority == "global" else "in"
    for q in intent.synthesized_queries:
        hits = await serper_search(q, settings, num=8, gl=gl)
        if not hits:
            hits = await bing_html_search(q, limit=8)
        if not hits:
            hits = await duckduckgo_html_search(q, limit=8)
        for h in hits:
            targets.append({**h, "query": q})
        if len(targets) >= 40:
            break
    seen: set[str] = set()
    uniq: list[dict] = []
    for t in targets:
        u = (t.get("url") or "").split("#")[0]
        if u and u not in seen:
            seen.add(u)
            uniq.append(t)
    return uniq
