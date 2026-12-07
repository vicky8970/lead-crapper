from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class Lead(BaseModel):
    id: int | None = None
    source_url: str = ""
    company_name: str = ""
    contact_name: str = ""
    email: str = ""
    phone: str = ""
    website: str = ""
    website_status: str = ""
    domain: str = ""
    address: str = ""
    linkedin: str = ""
    twitter: str = ""
    instagram: str = ""
    facebook: str = ""
    score: int = 0
    need_score: int = 0
    need_tags: str = ""
    industry: str = ""
    company_size_band: str = ""
    location: str = ""
    email_confidence: float = 0.0
    verification_status: str = "unverified"
    verified_at: str = ""
    source_prompt: str = ""
    raw_json: str = ""
    email_sent_at: str | None = None
    created_at: str | None = None


class AppSettings(BaseModel):
    schedule_enabled: bool = True
    schedule_time: str = "09:00"
    cron_expression: str = "0 9 * * *"
    schedule_query: str = (
        "US and Israel manufacturing healthcare retail owners needing website or software automation"
    )
    daily_target: int = 25
    auto_email_send: bool = True
    email_delay_seconds: int = 300
    last_run_key: str = ""
    last_run_date: str = ""
    smtp_email: str = "reply@zuxxis.in"
    geo_priority: str = "global"
    auto_scrape_running: bool = False


class SettingsUpdate(BaseModel):
    schedule_enabled: bool | None = None
    schedule_time: str | None = None
    schedule_query: str | None = None
    daily_target: int | None = None
    auto_email_send: bool | None = None
    email_delay_seconds: int | None = None
    geo_priority: str | None = None


class ConsultationIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    whatsapp: str = Field(..., min_length=1, max_length=50)


class SendNowIn(BaseModel):
    lead_email: str


class TestSendIn(BaseModel):
    to: str | None = None
    contact_name: str = "there"
    company_name: str = "your company"


class DrainQueueIn(BaseModel):
    batch_size: int = 20


class ResendQueueIn(BaseModel):
    batch_size: int = 90


class SSEEvent(BaseModel):
    type: str
    message: str | None = None
    data: dict[str, Any] | Lead | None = None
    valid_count: int | None = None
