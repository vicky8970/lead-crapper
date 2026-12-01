from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import dns.asyncresolver
import dns.exception
import httpx

from app.config import Settings, get_settings
from app.services.utils import (
    DISPOSABLE_DOMAINS,
    PLACEHOLDER_DOMAINS,
    PLACEHOLDER_LOCAL,
    is_role_or_department_inbox,
    validate_email_str,
)


@dataclass
class VerificationResult:
    email: str
    clean_email: str
    is_valid: bool
    verification_status: str  # valid | risky | invalid | unverified
    confidence: float
    is_role_based: bool = False
    is_disposable: bool = False
    is_placeholder: bool = False
    has_mx: bool = False
    reason: str = ""
    checked_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    extras: dict[str, Any] = field(default_factory=dict)


def _normalize_email(email: str) -> str:
    return (
        email.replace("\\u003e", "")
        .replace("&gt;", "")
        .replace("&lt;", "")
        .strip()
        .lower()
    )


async def _mx_lookup(domain: str) -> bool:
    try:
        resolver = dns.asyncresolver.Resolver()
        resolver.lifetime = 5.0
        answers = await resolver.resolve(domain, "MX")
        return len(answers) > 0
    except Exception:
        # DoH fallback
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                for url in (
                    f"https://cloudflare-dns.com/dns-query?name={domain}&type=MX",
                    f"https://dns.google/resolve?name={domain}&type=MX",
                ):
                    r = await client.get(url, headers={"Accept": "application/dns-json"})
                    if r.status_code == 200:
                        data = r.json()
                        answers = data.get("Answer") or []
                        if any(a.get("type") == 15 for a in answers):
                            return True
        except Exception:
            return False
    return False


async def _hunter_verify(email: str, api_key: str) -> dict[str, Any] | None:
    if not api_key:
        return None
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.get(
                "https://api.hunter.io/v2/email-verifier",
                params={"email": email, "api_key": api_key},
            )
            if r.status_code != 200:
                return None
            data = (r.json() or {}).get("data") or {}
            return data
    except Exception:
        return None


async def _docker_verifier(email: str, base_url: str) -> dict[str, Any] | None:
    if not base_url:
        return None
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            r = await client.get(f"{base_url.rstrip('/')}/verify", params={"email": email})
            if r.status_code == 200:
                return r.json()
    except Exception:
        return None
    return None


async def verify_business_email(
    email: str,
    settings: Settings | None = None,
    *,
    use_smtp: bool = False,
) -> VerificationResult:
    """
    Multi-layer verification. Never marks uncertain emails as fully valid.
    Confidence is the source of truth for outreach gating.
    """
    settings = settings or get_settings()
    clean = _normalize_email(email or "")
    result = VerificationResult(
        email=email or "",
        clean_email=clean,
        is_valid=False,
        verification_status="invalid",
        confidence=0.0,
    )

    if not clean or "@" not in clean:
        result.reason = "missing_or_malformed"
        return result

    if not validate_email_str(clean):
        result.reason = "rfc_syntax_failed"
        return result

    local, _, domain = clean.partition("@")
    if local in PLACEHOLDER_LOCAL or domain in PLACEHOLDER_DOMAINS:
        result.is_placeholder = True
        result.reason = "placeholder"
        return result

    if domain in DISPOSABLE_DOMAINS:
        result.is_disposable = True
        result.reason = "disposable"
        return result

    if is_role_or_department_inbox(local, domain):
        result.is_role_based = True
        result.verification_status = "invalid"
        result.confidence = 0.1
        result.reason = "role_inbox"
        return result

    has_mx = await _mx_lookup(domain)
    result.has_mx = has_mx
    if not has_mx:
        result.reason = "no_mx"
        result.confidence = 0.05
        return result

    # Base confidence after MX
    confidence = 0.55
    status = "risky"
    reason = "mx_only"

    hunter = await _hunter_verify(clean, settings.hunter_api_key)
    if hunter:
        h_status = (hunter.get("status") or "").lower()
        h_score = float(hunter.get("score") or 0)
        result.extras["hunter"] = {"status": h_status, "score": h_score}
        if h_status == "valid" or (h_status == "webmail" and h_score >= 70):
            confidence = max(confidence, min(0.95, 0.6 + h_score / 200))
            status = "valid"
            reason = f"hunter:{h_status}"
        elif h_status in {"invalid", "disposable"}:
            return VerificationResult(
                email=email,
                clean_email=clean,
                is_valid=False,
                verification_status="invalid",
                confidence=0.05,
                has_mx=True,
                reason=f"hunter:{h_status}",
            )
        elif h_status == "accept_all":
            confidence = max(confidence, 0.5)
            status = "risky"
            reason = "hunter:accept_all"

    docker = await _docker_verifier(clean, settings.email_verifier_url)
    if docker:
        result.extras["docker_verifier"] = docker
        if docker.get("valid") is True or docker.get("is_valid") is True:
            confidence = max(confidence, 0.8)
            status = "valid"
            reason = "docker_verifier"
        elif docker.get("valid") is False or docker.get("is_valid") is False:
            confidence = min(confidence, 0.25)
            status = "risky"
            reason = "docker_verifier_failed"

    # SMTP probing is optional and often blocked on cloud hosts — keep as risky signal only
    if use_smtp:
        reason = reason + "+smtp_skipped_default"

    is_valid = status == "valid" and confidence >= settings.min_email_confidence
    return VerificationResult(
        email=email,
        clean_email=clean,
        is_valid=is_valid,
        verification_status=status if has_mx else "invalid",
        confidence=round(confidence, 3),
        is_role_based=False,
        is_disposable=False,
        is_placeholder=False,
        has_mx=has_mx,
        reason=reason,
        extras=result.extras,
    )


async def verify_many(emails: list[str], concurrency: int = 5) -> list[VerificationResult]:
    sem = asyncio.Semaphore(concurrency)

    async def _one(e: str) -> VerificationResult:
        async with sem:
            return await verify_business_email(e)

    return await asyncio.gather(*[_one(e) for e in emails])
