"""Bounded OpenRouter requests for stored workspace keys and browser-supplied keys."""
import re

import httpx

from app.config import settings

API_ROOT = "https://openrouter.ai/api/v1"
RETRYABLE_STATUSES = {400, 404, 408, 429, 500, 502, 503, 504}
MODEL_PATTERN = r"^[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,125}$"


def is_free(model: str) -> bool:
    return model == "openrouter/free" or model.endswith(":free")


def clean_provider_error(message, key: str) -> str:
    if not isinstance(message, str):
        return "OpenRouter не прийняв запит"
    if key:
        message = message.replace(key, "[приховано]")
    return re.sub(r"\bsk-[\w-]+\b", "[приховано]", message)[:400]


async def call_openrouter(key: str, completion: dict | None = None) -> tuple[int, dict]:
    headers = {
        "Authorization": "Bearer " + key,
        "HTTP-Referer": settings.public_url.rstrip("/"),
        "X-Title": "PCM - Product Content Manager",
        "Content-Type": "application/json",
    }
    try:
        async with httpx.AsyncClient(timeout=42, follow_redirects=False, trust_env=False) as client:
            response = await (
                client.get(API_ROOT + "/key", headers=headers)
                if completion is None else
                client.post(API_ROOT + "/chat/completions", headers=headers, json=completion)
            )
    except httpx.TimeoutException:
        return 408, {"error": {"code": 408, "message": "Час очікування OpenRouter вичерпано"}}
    except httpx.RequestError:
        return 503, {"error": {"code": 503, "message": "Зв’язок із OpenRouter перервано"}}

    try:
        data = response.json()
    except ValueError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    if not response.is_success or "error" in data:
        error = data.get("error")
        error = error if isinstance(error, dict) else {}
        code = error.get("code")
        if isinstance(code, str) and code.isdecimal():
            code = int(code)
        status = response.status_code if not response.is_success else code
        if not isinstance(status, int) or not 400 <= status <= 599:
            status = 502
        return status, {"error": {"code": status, "message": clean_provider_error(error.get("message"), key)}}
    if completion is None:
        info = data.get("data")
        if not isinstance(info, dict):
            return 502, {"error": {"code": 502, "message": "OpenRouter не повернув дані про ключ"}}
        credits = {field: info[field] for field in ("label", "usage", "limit", "is_free_tier") if field in info}
        if "label" in credits:
            credits["label"] = clean_provider_error(credits["label"], key)
        return 200, {"data": credits}
    return 200, {field: data[field] for field in ("id", "model", "choices", "usage") if field in data}


def choice_text(payload: dict) -> str:
    choices = payload.get("choices")
    choice = choices[0] if isinstance(choices, list) and choices else None
    message = choice.get("message") if isinstance(choice, dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        return "".join(item["text"] for item in content if isinstance(item, dict) and isinstance(item.get("text"), str)).strip()
    return content.strip() if isinstance(content, str) else ""
