from __future__ import annotations

from typing import Any
from urllib.parse import quote

import httpx

# Nominatim usage policy: identify app, keep rate low.
USER_AGENT = "LeadScraperAI/2.0 (development-services-lead-gen; contact@localhost)"


async def geocode_place(place: str) -> dict[str, float] | None:
    if not place:
        return None
    url = (
        "https://nominatim.openstreetmap.org/search"
        f"?q={quote(place)}&format=json&limit=1"
    )
    try:
        async with httpx.AsyncClient(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
            r = await client.get(url)
            if r.status_code != 200:
                return None
            data = r.json()
            if not data:
                return None
            return {
                "lat": float(data[0]["lat"]),
                "lon": float(data[0]["lon"]),
            }
    except Exception:
        return None


async def discover_osm_businesses(
    place: str,
    *,
    amenity: str | None = None,
    radius_m: int = 6000,
    limit: int = 30,
) -> list[dict[str, Any]]:
    """
    Free OpenStreetMap Overpass discovery (global).
    Great for finding local SMBs; many lack websites → web-dev prospects.
    """
    coords = await geocode_place(place)
    if not coords:
        # Fallback geocode attempts
        for alt in (f"{place}, USA", place.split(",")[0].strip()):
            if alt and alt != place:
                coords = await geocode_place(alt)
                if coords:
                    break
    if not coords:
        return []

    filters = [
        'node["shop"]',
        'node["office"]',
        'node["craft"]',
        'node["amenity"="restaurant"]',
        'node["amenity"="cafe"]',
        'way["shop"]',
        'way["office"]',
        'way["craft"]',
    ]
    if amenity:
        filters.append(f'node["amenity"="{amenity}"]')
        filters.append(f'way["amenity"="{amenity}"]')

    around = f'(around:{radius_m},{coords["lat"]},{coords["lon"]})'
    union = "".join(f"{f}{around};" for f in filters)
    query = f"[out:json][timeout:45];({union});out center tags {limit};"

    endpoints = (
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
    )
    elements: list[dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=60.0, headers={"User-Agent": USER_AGENT}) as client:
            for ep in endpoints:
                try:
                    r = await client.post(ep, content=query.encode("utf-8"))
                    if r.status_code == 200:
                        elements = (r.json() or {}).get("elements") or []
                        if elements:
                            break
                except Exception:
                    continue
    except Exception:
        return []
    if not elements:
        return []

    leads: list[dict[str, Any]] = []
    for el in elements:
        tags = el.get("tags") or {}
        name = tags.get("name") or tags.get("brand")
        if not name:
            continue
        website = tags.get("website") or tags.get("contact:website") or ""
        email = tags.get("email") or tags.get("contact:email") or ""
        phone = tags.get("phone") or tags.get("contact:phone") or ""
        city = tags.get("addr:city") or place
        street = tags.get("addr:street") or ""
        leads.append(
            {
                "company_name": name,
                "contact_name": tags.get("owner") or tags.get("operator") or "",
                "email": email,
                "phone": phone,
                "website": website,
                "website_status": "" if website else "No Website (Web Dev Prospect)",
                "address": ", ".join(x for x in [street, city, tags.get("addr:country", "")] if x),
                "location": city,
                "source_url": f"https://www.openstreetmap.org/{el.get('type', 'node')}/{el.get('id')}",
                "source_prompt": f"osm:{place}",
                "industry": tags.get("shop") or tags.get("office") or tags.get("craft") or "",
                "raw_json": tags,
            }
        )
        if len(leads) >= limit:
            break
    return leads
