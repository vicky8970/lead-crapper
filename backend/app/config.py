from functools import lru_cache
from typing import Literal

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    app_env: Literal["development", "production", "test"] = "development"
    api_key: str = "dev-api-key-change-me"
    cors_origins: str = "*"
    geo_priority: Literal["global", "india"] = "global"
    daily_target_default: int = 25
    auto_email_send: bool = True

    db_backend: Literal["local", "d1"] = "local"
    sqlite_path: str = "./data/leads.db"

    cloudflare_account_id: str = ""
    cloudflare_api_token: str = Field(
        default="",
        validation_alias=AliasChoices(
            "CLOUDFLARE_API_TOKEN",
            "CLOUDFLARE_D1_TOKEN",
            "cloudflare_api_token",
        ),
    )
    cloudflare_d1_database_id: str = Field(
        default="77548f57-4374-4640-b163-d9685cce65ff",
        validation_alias=AliasChoices(
            "CLOUDFLARE_D1_DATABASE_ID",
            "CLOUDFLARE_DATABASE_ID",
            "cloudflare_d1_database_id",
        ),
    )

    redis_url: str = "redis://127.0.0.1:6379/0"
    redis_host: str = ""
    redis_port: int = 6379
    redis_password: str = ""
    redis_tls: bool = False

    gemini_api_key: str = ""
    openai_api_key: str = ""
    serper_api_key: str = ""
    hunter_api_key: str = ""
    abstract_api_key: str = ""
    apollo_api_key: str = ""

    resend_api_key: str = ""
    resend_from_email: str = "reply@zuxxis.in"
    notify_email: str = ""
    email_subject: str = "Need Help With Any Upcoming Development Projects?"
    email_send_delay: int = 300
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""

    email_verifier_url: str = ""

    # Qualification gate — person emails with enough need signal
    min_need_score: int = Field(default=20, ge=0, le=100)
    min_email_confidence: float = Field(default=0.50, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def assemble_redis_url(self) -> "Settings":
        # Prefer explicit REDIS_URL; otherwise build from Upstash-style parts.
        default_local = "redis://127.0.0.1:6379/0"
        if self.redis_url and self.redis_url != default_local:
            return self
        if self.redis_host and self.redis_password:
            scheme = "rediss" if self.redis_tls else "redis"
            self.redis_url = (
                f"{scheme}://default:{self.redis_password}"
                f"@{self.redis_host}:{self.redis_port}/0"
            )
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        if self.cors_origins.strip() == "*":
            return ["*"]
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def d1_configured(self) -> bool:
        return bool(
            self.cloudflare_account_id
            and self.cloudflare_api_token
            and self.cloudflare_d1_database_id
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
