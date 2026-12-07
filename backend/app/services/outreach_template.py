"""Zuxxis outreach email — plain text only (better primary-inbox delivery)."""

from __future__ import annotations

from typing import Any

from app.config import Settings

OUTREACH_SUBJECT_DEFAULT = "Need Help With Any Upcoming Development Projects?"


def _first_name(contact_name: str) -> str:
    parts = (contact_name or "").strip().split()
    if not parts:
        return "there"
    if parts[0].lower() in {"mr", "mrs", "ms", "dr", "owner", "ceo", "founder"}:
        return parts[1] if len(parts) > 1 else "there"
    return parts[0]


def outreach_subject(settings: Settings | None = None, company_name: str = "") -> str:
    raw = (settings.email_subject if settings else "") or OUTREACH_SUBJECT_DEFAULT
    if "{company_name}" in raw:
        return raw.replace("{company_name}", company_name or "your company")
    if "{first_name}" in raw:
        return raw.replace("{first_name}", "there")
    return raw


def generate_outreach_text(contact_name: str = "", company_name: str = "") -> str:
    first = _first_name(contact_name)
    return (
        f"Hi {first},\n\n"
        f"I hope you're doing well.\n\n"
        f"I'm Vicky from Zuxxis. We help businesses to build and improve their digital solutions, "
        f"including:\n\n"
        f"• Websites and eCommerce platforms.\n"
        f"• Android and iOS mobile applications.\n"
        f"• Custom software and business applications.\n"
        f"• CRM and ERP systems.\n"
        f"• Website improvements, maintenance, and technical support.\n"
        f"• Business automation, API integrations, and payment gateways & any more things.\n\n"
        f"Whether you need something built from scratch or want to improve your existing systems, "
        f"our team can help with reliable and cost-effective development solutions.\n\n"
        f"Do you have any current or upcoming development requirements? If yes, simply reply \"Yes\" "
        f"with your contact information, and we can discuss your requirements.\n\n"
        f"Looking forward to hearing from you!\n\n"
        f"Best regards,\n"
        f"Vicky\n"
        f"Zuxxis\n"
        f"https://zuxxis.in\n"
        f"+91 8287149587\n"
        f"+91 70558 54557\n"
    )


def build_outreach_message(
    contact_name: str = "",
    company_name: str = "",
    settings: Settings | None = None,
) -> dict[str, Any]:
    return {
        "subject": outreach_subject(settings, company_name),
        "text": generate_outreach_text(contact_name, company_name),
    }


def generate_outreach_email(
    contact_name: str = "",
    company_name: str = "",
    *,
    title: str = "",
    industry: str = "",
) -> str:
    return generate_outreach_text(contact_name, company_name)