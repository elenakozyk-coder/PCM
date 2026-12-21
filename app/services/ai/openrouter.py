"""OpenRouter Vision adapter; free routing never falls back to paid models."""
import base64
import json

from app.config import settings
from app.schemas.magic import ExtractionResult
from app.services.ai.openrouter_transport import RETRYABLE_STATUSES, call_openrouter, choice_text, is_free
from app.services.ai.vision_contract import SYSTEM_PROMPT, context, parse_result
from app.services.security import fail


class RetryableOpenRouter(Exception):
    pass


def api_key():
    from app.services.ai.workspace_provider import current
    return current().get("workspace_key") or settings.openrouter_api_key.get_secret_value()


def model():
    from app.services.ai.workspace_provider import current
    return current().get("model") or settings.openrouter_model


def ensure_provider():
    from app.services.ai.workspace_provider import current
    if not api_key():
        fail(503, "OpenRouter ще не підключено. Додайте API-ключ у розділі «Інтеграції» або OPENROUTER_API_KEY до серверного .env")
    selected_model = model()
    if not current().get("workspace_key") and settings.ai_free_only and not is_free(selected_model):
        fail(503, "Увімкнено AI_FREE_ONLY: виберіть openrouter/free або модель із суфіксом :free")


async def request_openrouter(payload):
    selected = payload["model"]
    backup = ("google/gemini-3.8-flash", "openai/gpt-4o-mini", "openrouter/free")
    models = dict.fromkeys((selected, *backup))
    if is_free(selected):
        models = dict.fromkeys(candidate for candidate in models if is_free(candidate))
    last_status = 502
    for candidate in models:
        status, data = await call_openrouter(api_key(), {**payload, "model": candidate})
        if status == 200 and choice_text(data):
            return data
        last_status = status if status != 200 else 502
        if status == 401:
            fail(503, "OpenRouter відхилив API-ключ (401). Перевірте підключення в налаштуваннях")
        if status == 402:
            fail(503, "Вичерпано баланс або ліміт ключа OpenRouter (402). Перевірте баланс або виберіть безкоштовну модель")
        if status != 200 and status not in RETRYABLE_STATUSES:
            fail(502, f"OpenRouter не прийняв запит ({status}). Перевірте доступ моделі до аналізу зображень")
    raise RetryableOpenRouter(last_status)


async def extract(image, draft, instruction=""):
    ensure_provider()
    grammar = json.dumps(ExtractionResult.model_json_schema(), ensure_ascii=False, separators=(",", ":"))
    payload = {"model": model(), "max_tokens": 8192, "stream": False,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT + "\nСхема JSON: " + grammar}, {"role": "user", "content": [
            {"type": "text", "text": "Проаналізуй товар. Контекст: " + context(draft, instruction)},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(image).decode()}}]}]}
    try:
        response = await request_openrouter(payload)
    except RetryableOpenRouter as exc:
        fail(503, f"OpenRouter не завершив аналіз фото ({exc}). Перевірте модель або спробуйте пізніше")
    try:
        choice = response["choices"][0]
        if choice["finish_reason"] != "stop" or choice["message"].get("refusal"):
            fail(502, "OpenRouter не завершив розпізнавання товару")
        text = choice_text(response)
        if not text:
            raise ValueError()
    except (KeyError, IndexError, TypeError, ValueError):
        fail(502, "OpenRouter повернув порожній або некоректний результат")
    return parse_result(text, draft, "OpenRouter")
