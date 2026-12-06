"""Explicit provider strategy for batches, with legacy Claude compatibility."""
from app.config import settings
from app.schemas.generation import GenerationCapabilities
from app.schemas.magic import EditorDraft
from app.schemas.saas import CardInput
from app.services import claude
from app.services.ai import vision
from app.services.ai.anthropic_client import ensure_provider as ensure_claude


def uses_claude():
    from app.services.ai.workspace_provider import current
    if current().get("provider"):
        return current()["provider"] == "anthropic"
    return settings.ai_provider == "anthropic" or (settings.ai_provider == "auto" and not settings.gemini_api_key.get_secret_value() and not settings.openrouter_api_key.get_secret_value())


def capabilities(*, is_guest):
    if uses_claude():
        return claude.capabilities(is_guest=is_guest)
    info = vision.capabilities()
    return GenerationCapabilities(**info,
        reason=None if info["ready"] else "workers_disabled" if info["configured"] else "provider_unavailable",
        max_images=min(5, settings.max_batch_images) if is_guest else settings.max_batch_images)


def ensure_provider():
    if uses_claude():
        ensure_claude()
    else:
        vision.ensure_provider()


async def validate_generation_request(options):
    if uses_claude():
        await claude.validate_generation_request(options)


async def generate_card(image, options, sku):
    if uses_claude():
        return await claude.generate_card(image, options, sku)
    result = await vision.extract(image, EditorDraft(sku=sku), instruction=options.prompt)
    data = result["product"]
    if "title" not in options.fields:
        data["title"] = "Новий товар"
    if "description" not in options.fields:
        data["description"], data["translations"] = "", {}
    if "price" not in options.fields:
        data["price"] = None
        data["notes"] = "\n".join(line for line in data["notes"].splitlines() if not line.startswith("Ціна — оцінка AI"))
    return CardInput.model_validate(data)
