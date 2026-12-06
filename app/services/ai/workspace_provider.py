"""Per-request AI credentials; ContextVars isolate concurrent tenants."""
from contextlib import contextmanager
from contextvars import ContextVar
import hashlib

from sqlalchemy import select
from app.config import settings
from app.models.saas import Connection
from app.services.security import cipher, fail

_context = ContextVar("pcm_workspace_ai", default=None)


def current():
    return _context.get() or {}


def resolve(db, workspace_id, pinned=None):
    row = db.scalar(select(Connection).where(Connection.workspace_id == workspace_id, Connection.destination == "api_router"))
    key = None
    if row and row.secret:
        try:
            key = cipher().decrypt(row.secret.encode()).decode()
        except Exception:
            fail(409, "Повторно збережіть ключ OpenRouter цього простору")
    row_config = row.config if row and isinstance(row.config, dict) else {}
    model = row_config.get("model") if isinstance(row_config.get("model"), str) and row_config.get("model") else None
    config = {"workspace_key": key, "provider": "openrouter" if key else None, "model": model if key else None}
    if pinned and pinned.get("_provider"):
        config["provider"] = pinned["_provider"]
    if pinned and pinned.get("_model"):
        config["model"] = pinned["_model"]
    with use(config):
        from app.services.ai import vision
        from app.services.generation_provider import uses_claude
        provider = "anthropic" if uses_claude() else vision.selected()
    key_fingerprint = None
    if provider == "openrouter":
        token = key or settings.openrouter_api_key.get_secret_value()
        key_fingerprint = ("workspace:" if key else "server:") + hashlib.sha256(token.encode()).hexdigest()
    if pinned and pinned.get("_credential") and pinned["_credential"] != key_fingerprint:
        fail(409, "Ключ OpenRouter змінився після постановки в чергу. Створіть нову AI-дію; квиток буде повернуто")
    config["metadata"] = {"_provider": provider, "_credential": key_fingerprint}
    if model and key:
        config["metadata"]["_model"] = model
    return config


@contextmanager
def use(config):
    token = _context.set(config)
    try:
        yield
    finally:
        _context.reset(token)
