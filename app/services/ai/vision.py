"""Shared Gemini/OpenRouter strategy used by product drafts and integrations."""
from fastapi import HTTPException
from app.config import settings
from app.schemas.magic import EditorDraft
from app.services.ai import gemini, openrouter
from app.services.ai.image_input import load_image
from app.services.security import fail


def selected():
    from app.services.ai.workspace_provider import current
    if current().get("provider"):
        return current()["provider"]
    if settings.ai_provider == "auto":
        return "gemini" if settings.gemini_api_key.get_secret_value() else "openrouter" if settings.openrouter_api_key.get_secret_value() else "gemini"
    return settings.ai_provider


def adapter(provider=None):
    name = provider or selected()
    if name not in {"gemini", "openrouter"}:
        fail(503, "Для AI Magic виберіть AI_PROVIDER=gemini або openrouter")
    return gemini if name == "gemini" else openrouter


def ensure_provider():
    adapter().ensure_provider()


def capabilities():
    name = selected()
    label = "OpenRouter" if name == "openrouter" else "Google Gemini" if name == "gemini" else "Anthropic"
    model = openrouter.model() if name == "openrouter" else settings.gemini_model if name == "gemini" else settings.anthropic_model
    try:
        ensure_provider()
        configured, message = True, f"{label} готовий до роботи" if settings.run_workers else "Обробник AI-завдань вимкнено"
    except HTTPException as cause:
        configured, message = False, f"{label} ще не підключено або потребує налаштування. Ручне редагування працює без AI."
    return {"provider": label, "model": model, "configured": configured, "ready": configured and settings.run_workers, "message": message}


async def extract(image, draft, instruction="", provider=None):
    return await adapter(provider).extract(image, draft, instruction)


async def generate_product(image: bytes | str, prompt: str = "", draft: EditorDraft | dict | None = None):
    """For trusted server callers; API routes must reserve/settle a ticket.

    Accepts binary, base64/data URI or a public HTTPS URL; returns a validated
    product dictionary plus warnings. Never publishes or saves automatically.
    """
    if len(prompt) > 4000:
        fail(422, "Промпт перевищує 4000 символів")
    ensure_provider()
    normalized = await load_image(image)
    validated = draft if isinstance(draft, EditorDraft) else EditorDraft.model_validate(draft or {})
    return await extract(normalized, validated, prompt)
