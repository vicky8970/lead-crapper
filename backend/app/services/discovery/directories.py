from __future__ import annotations

from typing import Any
from urllib.parse import quote

import httpx
from bs4 import BeautifulSoup

from app.config import Settings
from app.services.discovery.serper import serper_search
from app.services.utils import sanitize_string


async def discover_india_directory_leads(
    niche: str,
    city: str,
    settings: Settings,
    *,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """
    Secondary channel (India). Uses public search snippets for JustDial/Sulekha/IndiaMart.
    Respects that we only use publicly indexed snippets + linked pages — no login bypass.
    """
    queries = [
        f"site:justdial.com {niche} {city} contact",
        f"site:sulekha.com {niche} {city}",
        f"site:indiamart.com {niche} {city}",
    ]
    results: list[dict[str, Any]] = []
    for q in queries:
        hits = await serper_search(q, settings, num=8, gl="in")
        for hit in hits:
            results.append(
                {
                    "company_name": sanitize_string(hit.get("title", "").split("-")[0], 150),
                    "contact_name": "",
                    "email": "",
                    "phone": "",
                    "website": "",
                    "website_status": "No Website (Web Dev Prospect)",
                    "address": city,
                    "location": f"{city}, India",
                    "source_url": hit.get("url") or "",
                    "source_prompt": q,
                    "industry": niche,
                    "raw_json": hit,
                }
            )
            if len(results) >= limit:
                return results

    # Fallback: DuckDuckGo HTML (no key)
    if len(results) < 5:
        ddg = await duckduckgo_html_search(f"{niche} {city} justdial")
        for hit in ddg:
            results.append(
                {
                    "company_name": sanitize_string(hit.get("title", ""), 150),
                    "contact_name": "",
                    "email": "",
                    "phone": "",
                    "website": "",
                    "website_status": "No Website (Web Dev Prospect)",
                    "address": city,
                    "location": f"{city}, India",
                    "source_url": hit.get("url") or "",
                    "source_prompt": f"ddg:{niche}:{city}",
                    "industry": niche,
                    "raw_json": hit,
                }
            )
    return results[:limit]


async def duckduckgo_html_search(query: str, limit: int = 10) -> list[dict[str, Any]]:
    url = f"https://html.duckduckgo.com/html/?q={quote(query)}"
    try:
        async with httpx.AsyncClient(
            timeout=20.0,
            headers={"User-Agent": "LeadScraperAI/2.0"},
            follow_redirects=True,
        ) as client:
            r = await client.get(url)
            if r.status_code != 200:
                return []
            soup = BeautifulSoup(r.text, "lxml")
            out: list[dict[str, Any]] = []
            for res in soup.select(".result"):
                a = res.select_one("a.result__a")
                sn = res.select_one(".result__snippet")
                if not a or not a.get("href"):
                    continue
                out.append(
                    {
                        "title": a.get_text(" ", strip=True),
                        "url": a["href"],
                        "snippet": sn.get_text(" ", strip=True) if sn else "",
                    }
                )
                if len(out) >= limit:
                    break
            return out
    except Exception:
        return []
