from __future__ import annotations

import base64
from typing import Any
from urllib.parse import quote, urlparse, parse_qs, unquote

import httpx
from bs4 import BeautifulSoup

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)


def _unwrap_bing_url(href: str) -> str:
    if not href:
        return ""
    if "bing.com/ck/a" in href or "/ck/a" in href:
        try:
            qs = parse_qs(urlparse(href).query)
            vals = qs.get("u") or []
            if vals:
                raw = unquote(vals[0])
                if raw.startswith("http"):
                    return raw
                # Bing format: a1 + base64url(https://...)
                if raw.startswith("a1"):
                    b64 = raw[2:] + "=" * (-len(raw[2:]) % 4)
                    decoded = base64.urlsafe_b64decode(b64.encode("utf-8")).decode("utf-8", "ignore")
                    if decoded.startswith("http"):
                        return decoded
        except Exception:
            pass
    if href.startswith("http") and "bing.com/" not in href:
        return href
    return ""


async def bing_html_search(query: str, limit: int = 10) -> list[dict[str, Any]]:
    url = f"https://www.bing.com/search?q={quote(query)}&count={max(limit, 10)}"
    try:
        async with httpx.AsyncClient(
            timeout=25.0,
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9"},
        ) as client:
            r = await client.get(url)
            if r.status_code != 200:
                return []
            soup = BeautifulSoup(r.text, "lxml")
            out: list[dict[str, Any]] = []
            for li in soup.select("li.b_algo"):
                a = li.select_one("h2 a")
                if not a or not a.get("href"):
                    continue
                href = _unwrap_bing_url(a["href"])
                if not href.startswith("http"):
                    continue
                sn = li.select_one(".b_caption p") or li.select_one("p")
                out.append(
                    {
                        "title": a.get_text(" ", strip=True),
                        "url": href,
                        "snippet": sn.get_text(" ", strip=True) if sn else "",
                    }
                )
                if len(out) >= limit:
                    break
            return out
    except Exception:
        return []
