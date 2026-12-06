import json
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_random_exponential

from app.config import settings
from app.services.ai.prompts import SYSTEM
from app.services.security import fail


class RetryableAIError(Exception):
    def __init__(self, retry_after: float = 0):
        self.retry_after = retry_after


class RateLimited(RetryableAIError):
    pass


def retired_model() -> bool:
    return settings.anthropic_model.startswith("claude-3-5-sonnet")


def ensure_provider():
    if not settings.anthropic_api_key:
        fail(503, "AI ще не підключено. Додайте ANTHROPIC_API_KEY на сервері")
    if retired_model():
        fail(503, "Claude 3.5 Sonnet виведено з експлуатації. Вкажіть підтримувану ANTHROPIC_MODEL")


def retry_delay(value: str | None) -> float:
    if not value:
        return 0
    try:
        return max(0, min(60, float(value)))
    except ValueError:
        try:
            moment = parsedate_to_datetime(value).astimezone(timezone.utc)
            return max(0, min(60, (moment - datetime.now(timezone.utc)).total_seconds()))
        except (ValueError, TypeError, OverflowError):
            return 0


_jitter = wait_random_exponential(min=1, max=12)


def backoff(state):
    return max(_jitter(state), getattr(state.outcome.exception(), "retry_after", 0))


@retry(retry=retry_if_exception_type(RetryableAIError), wait=backoff, stop=stop_after_attempt(4), reraise=True)
async def request_claude(payload: dict, *, system: str = SYSTEM) -> dict:
    ensure_provider()
    body = {**payload, "model": settings.anthropic_model, "max_tokens": payload.get("max_tokens", 3000), "system": system}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(80, connect=5)) as client:
            response = await client.post("https://api.anthropic.com/v1/messages", headers={
                "x-api-key": settings.anthropic_api_key.get_secret_value(), "anthropic-version": "2023-06-01",
            }, json=body)
    except httpx.TimeoutException:
        fail(504, "AI не відповів вчасно. Спробуйте ще раз")
    except httpx.RequestError:
        fail(502, "Не вдалося з’єднатися з AI. Спробуйте пізніше")
    if response.status_code == 429:
        raise RateLimited(retry_delay(response.headers.get("retry-after")))
    if response.status_code in {500, 502, 503, 504, 529}:
        raise RetryableAIError(retry_delay(response.headers.get("retry-after")))
    if response.status_code in {401, 403}:
        fail(503, "Anthropic не прийняв API-ключ. Адміністратор має перевірити налаштування AI")
    if response.status_code == 404:
        fail(503, "Налаштована модель Claude недоступна. Перевірте ANTHROPIC_MODEL і доступ акаунту")
    if response.is_error:
        fail(502, f"AI-сервіс відхилив запит: HTTP {response.status_code}")
    try:
        data = response.json()
    except (ValueError, json.JSONDecodeError):
        fail(502, "AI повернув некоректну відповідь")
    if not isinstance(data, dict) or not isinstance(data.get("content"), list):
        fail(502, "AI повернув некоректну структуру відповіді")
    if data.get("stop_reason") == "max_tokens":
        fail(502, "AI не завершив відповідь. Спробуйте ще раз")
    return data
