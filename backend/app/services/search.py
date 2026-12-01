from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.config import Settings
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


GLOBAL_CITIES = [
    "New York, USA",
    "London, UK",
    "Toronto, Canada",
    "Sydney, Australia",
    "Dubai, UAE",
    "Berlin, Germany",
    "Singapore",
    "Austin, USA",
]


def interpret_lead_prompt(prompt: str, geo_priority: str = "global") -> PromptIntent:
    raw = (prompt or "").strip()
    lower = raw.lower()
    no_website = any(
        x in lower
        for x in ("no website", "without website", "outdated website", "needs website")
    )
    justdial = any(x in lower for x in ("justdial", "sulekha", "indiamart", "india"))
    maps = "maps" in lower or "near me" in lower

    # crude location extraction: "... in <location>"
    loc = ""
    m = re.search(r"\bin\s+([A-Za-z0-9,\s]+)$", raw, re.I)
    if m:
        loc = m.group(1).strip()
    niche = re.sub(r"\bin\s+[A-Za-z0-9,\s]+$", "", raw, flags=re.I).strip() or raw

    queries: list[str] = []
    if geo_priority == "global":
        base_locs = [loc] if loc else GLOBAL_CITIES[:4]
    else:
        base_locs = [loc] if loc else ["Mumbai, India", "Delhi, India", "Bengaluru, India"]

    for place in base_locs:
        queries.append(f"{niche} {place} contact email")
        queries.append(f"{niche} {place} outdated website OR \"no website\"")
        queries.append(f"{niche} {place} \"looking for developer\" OR \"need website\"")
        if no_website:
            queries.append(f"{niche} {place} without website owner email")

    return PromptIntent(
        raw_prompt=raw,
        niche=niche,
        location=loc or (base_locs[0] if base_locs else ""),
        no_website_intent=no_website,
        justdial_intent=justdial,
        maps_intent=maps,
        synthesized_queries=queries[:12],
    )


async def discover_search_targets(intent: PromptIntent, settings: Settings) -> list[dict]:
    targets: list[dict] = []
    gl = "us" if settings.geo_priority == "global" else "in"
    for q in intent.synthesized_queries:
        hits = await serper_search(q, settings, num=8, gl=gl)
        if not hits:
            hits = await duckduckgo_html_search(q, limit=8)
        for h in hits:
            targets.append({**h, "query": q})
        if len(targets) >= 40:
            break
    # de-dupe by url
    seen: set[str] = set()
    uniq: list[dict] = []
    for t in targets:
        u = (t.get("url") or "").split("#")[0]
        if u and u not in seen:
            seen.add(u)
            uniq.append(t)
    return uniq
