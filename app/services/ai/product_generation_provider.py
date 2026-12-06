"""Provider selection for authenticated photo-to-product generation."""

from __future__ import annotations

import base64
import json

from app.config import settings
from app.schemas.ai_product import GeneratedProduct
from app.services.ai.product_generation import (
    GenerationError,
    SYSTEM_PROMPT,
    generate_product as generate_openai_product,
    parse_ai_json,
    parse_product_json,
    response_schema,
)


def selected_provider() -> str:
    from app.services.ai import openrouter, workspace_provider

    configured = settings.ai_product_generation_provider
    openai_ready = bool(settings.openai_api_key.get_secret_value())
    openrouter_ready = bool(openrouter.api_key())
    if workspace_provider.current().get("provider") == "openrouter":
        return "openrouter"
    if configured != "auto":
        return configured
    if settings.ai_provider == "openrouter":
        return "openrouter"
    if openai_ready:
        return "openai"
    if openrouter_ready:
        return "openrouter"
    return "openai"


def is_configured() -> bool:
    from app.services.ai import openrouter

    provider = selected_provider()
    if provider == "openrouter":
        return bool(openrouter.api_key())
    return bool(settings.openai_api_key.get_secret_value())


async def generate_product(image: bytes) -> GeneratedProduct:
    if selected_provider() == "openai":
        return await generate_openai_product(image)
    return await _generate_openrouter_product(image)


async def _generate_openrouter_product(image: bytes) -> GeneratedProduct:
    from app.services.ai import openrouter

    openrouter.ensure_provider()
    system_prompt = (
        SYSTEM_PROMPT
        + '\nТранспортний формат: обгорни об’єкт у {"product": об’єкт}. '
        + 'При нерозпізнаному товарі поверни {"product": null}.'
    )
    payload = {
        "model": openrouter.model(),
        "max_tokens": 1800,
        "stream": False,
        "messages": [
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Створи картку товару з цього фото."},
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": "data:image/jpeg;base64," + base64.b64encode(image).decode("ascii"),
                            "detail": "high",
                        },
                    },
                ],
            },
        ],
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "product_generation",
                "strict": True,
                "schema": response_schema(),
            },
        },
        "provider": {"require_parameters": True},
    }

    try:
        response = await openrouter.request_openrouter(payload)
    except openrouter.RetryableOpenRouter as exc:
        raise GenerationError(
            "AI_RATE_LIMITED",
            "OpenRouter тимчасово перевантажений. Спробуйте пізніше",
            503,
        ) from exc

    try:
        choice = response["choices"][0]
        message = choice["message"]
        if message.get("refusal"):
            raise GenerationError("AI_REFUSED", "AI не може проаналізувати це фото", 422)
        if choice.get("finish_reason") != "stop":
            raise GenerationError("INCOMPLETE_AI_OUTPUT", "OpenRouter не завершив аналіз товару")
        envelope = parse_ai_json(message["content"])
        if not isinstance(envelope, dict) or set(envelope) != {"product"}:
            raise ValueError("Invalid product envelope")
        if envelope["product"] is None:
            raise GenerationError(
                "PRODUCT_NOT_RECOGNIZED",
                "Не вдалося розпізнати товар. Завантажте чіткіше фото",
                422,
            )
        return parse_product_json(json.dumps(envelope["product"], ensure_ascii=False))
    except GenerationError:
        raise
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise GenerationError("INVALID_AI_OUTPUT", "OpenRouter повернув некоректний результат") from exc