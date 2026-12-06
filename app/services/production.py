"""Fail closed on unsafe production settings; never include secret values in errors."""
from urllib.parse import urlsplit
from app.config import settings


def validate_configuration():
    if settings.environment == "local":
        return
    parsed = urlsplit(settings.public_url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.path not in {"", "/"} or parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise RuntimeError("PUBLIC_URL must be the public HTTPS origin")
    if settings.debug or settings.enable_legacy_api:
        raise RuntimeError("DEBUG and ENABLE_LEGACY_API must be false in production")
    if not settings.redis_url.get_secret_value():
        raise RuntimeError("REDIS_URL is required in production")
    if not settings.billing_enabled:
        raise RuntimeError("Production requires BILLING_ENABLED=true; free beta plan switching is local-only")
    from app.services.monobank_gateway import ready
    if not ready():
        raise RuntimeError("MONOBANK_TOKEN is required for production billing")
    from app.services.secret_cipher import encryption_key
    encryption_key()
