from pathlib import Path
from typing import Literal

from pydantic import AliasChoices, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


PROJECT_ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    app_name: str = "AI Product Processor"
    database_url: str = "sqlite:///" + (PROJECT_ROOT / "ai_product_processor.db").as_posix()
    debug: bool = True
    test_mode: bool = True
    read_only_mode: bool = True
    allow_api_updates: bool = False
    google_application_credentials: str = ""
    openai_api_key: SecretStr = SecretStr("")
    openai_content_model: str = "gpt-4o-mini"
    openai_vision_model: str = "gpt-4o"
    ai_product_generation_provider: Literal["auto", "openai", "openrouter"] = "auto"
    ai_generation_token: SecretStr = SecretStr("")
    universal_export_spreadsheet_id: str = ""
    universal_export_worksheet: str = "Products"
    environment: str = "local"
    jwt_secret: SecretStr = SecretStr("")
    encryption_key: SecretStr = SecretStr("")
    cookie_secure: bool = False
    public_url: str = "http://127.0.0.1:8000"
    enable_legacy_api: bool = False
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: SecretStr = SecretStr("")
    smtp_from: str = ""
    smtp_starttls: bool = True
    telegram_bot_token: SecretStr = SecretStr("")
    telegram_chat_id: str = ""
    security_notifications_enabled: bool = True
    security_mutations_per_minute: int = Field(default=240, ge=1)
    security_denials_per_minute: int = Field(default=20, ge=1)
    google_oauth_client_id: str = Field(default="", validation_alias=AliasChoices("GOOGLE_OAUTH_CLIENT_ID", "VITE_GOOGLE_CLIENT_ID"))
    google_oauth_client_secret: SecretStr = SecretStr("")
    # Apple Sign In
    apple_oauth_client_id: str = Field(default="", validation_alias=AliasChoices("APPLE_OAUTH_CLIENT_ID", "VITE_APPLE_CLIENT_ID"))
    apple_oauth_team_id: str = ""
    apple_oauth_key_id: str = ""
    apple_oauth_private_key: SecretStr = SecretStr("")
    # Auth settings
    email_verification_required: bool = True
    password_min_strength: int = Field(default=2, ge=0, le=4)
    account_lockout_threshold: int = Field(default=5, ge=1)
    account_lockout_duration_minutes: int = Field(default=15, ge=1)
    anthropic_api_key: SecretStr = SecretStr("")
    anthropic_model: str = "claude-sonnet-5-5"
    ai_provider: Literal["gemini", "openrouter", "anthropic", "auto"] = "gemini"
    gemini_api_key: SecretStr = SecretStr("")
    gemini_model: str = Field(default="gemini-3.8-flash", pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$")
    openrouter_api_key: SecretStr = SecretStr("")
    openrouter_proxy_enabled: bool = True
    openrouter_model: str = Field(default="openrouter/free", min_length=1, max_length=150, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$")
    ai_free_only: bool = True
    redis_url: SecretStr = SecretStr("")
    billing_enabled: bool = False
    demo_mode: bool = False
    beta_sandbox_enabled: bool = True
    rozetka_catalog_sync_url: str = ""
    monomarket_catalog_sync_url: str = ""
    monobank_token: SecretStr = SecretStr("")
    monobank_test_mode: bool = True
    monobank_recurring_enabled: bool = False
    billing_currency: Literal["uah", "eur"] = "uah"
    # Minor currency units (UAH kopecks or EUR cents). Unpriced offers are disabled.
    # New plans: START (7€), GROWTH (13€), SCALE (19€)
    billing_start_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_growth_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_scale_minor: int | None = Field(default=None, ge=1, le=10000000)
    # Legacy plans (kept for migration compatibility)
    billing_lite_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_standard_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_pro_minor: int | None = Field(default=None, ge=1, le=10000000)
    # Addons
    billing_ttn_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_tickets_100_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_tickets_500_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_tickets_1000_minor: int | None = Field(default=None, ge=1, le=10000000)
    billing_manager_minor: int | None = Field(default=None, ge=1, le=1000000)
    billing_worker_minor: int | None = Field(default=None, ge=1, le=1000000)
    ai_tickets_start: int = Field(default=50, ge=0)
    ai_tickets_growth: int = Field(default=200, ge=0)
    ai_tickets_scale: int = Field(default=500, ge=0)
    # Legacy AI tickets
    ai_tickets_lite: int = Field(default=100, ge=0)
    ai_tickets_standard: int = Field(default=500, ge=0)
    ai_tickets_pro: int = Field(default=1000, ge=0)
    ai_tickets_guest: int = Field(default=5, ge=0)
    guest_hours: int = 2
    guest_sku_limit: int = 25
    max_batch_images: int = 60
    queue_concurrency: int = Field(default=3, ge=1, le=16)
    run_workers: bool = True
    cors_origins: list[str] = [
        "http://localhost:3000", "http://127.0.0.1:3000",
        "http://localhost:5173", "http://127.0.0.1:5173",
    ]

    @field_validator("debug", mode="before")
    @classmethod
    def normalize_debug(cls, value):
        # Some Windows environments define DEBUG=release globally.
        if isinstance(value, str) and value.strip().lower() in {"release", "production"}:
            return False
        return value

    model_config = SettingsConfigDict(env_file=PROJECT_ROOT / ".env", env_file_encoding="utf-8", extra="ignore")


settings = Settings()
