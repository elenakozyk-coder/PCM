"""OpenRouter Vision adapter; free routing never falls back to paid models."""
import base64
import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_random_exponential

from app.config import settings
from app.services.ai.structured import json_format
from app.schemas.magic import ExtractionResult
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
    if not current().get("workspace_key") and settings.ai_free_only and selected_model != "openrouter/free" and not selected_model.endswith(":free"):
        fail(503, "Увімкнено AI_FREE_ONLY: виберіть openrouter/free або модель із суфіксом :free")


@retry(retry=retry_if_exception_type(RetryableOpenRouter), stop=stop_after_attempt(3), wait=wait_random_exponential(multiplier=1, max=8), reraise=True)
async def request_openrouter(payload):
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(100, connect=10), follow_redirects=False, trust_env=False) as client:
            response = await client.post("https://openrouter.ai/api/v1/chat/completions", json=payload,
                headers={"Authorization": "Bearer " + api_key(), "X-Title": "PCM Product Catalog Manager"})
    except httpx.RequestError:
        fail(503, "Зв’язок із OpenRouter перервано. Квиток буде повернуто")
    if response.status_code in {429, 500, 502, 503, 504}:
        raise RetryableOpenRouter()
    if response.status_code == 402:
        fail(503, "OpenRouter відхилив запит через баланс або ліміти акаунта. Перевірте безкоштовну модель")
    if not response.is_success:
        fail(503 if response.status_code in {400, 401, 403, 404} else 502, "OpenRouter не прийняв запит. Перевірте ключ і підтримку Vision / JSON Schema обраною моделлю")
    try:
        return response.json()
    except ValueError:
        fail(502, "OpenRouter повернув некоректну відповідь")


async def extract(image, draft, instruction=""):
    ensure_provider()
    grammar = json_format(ExtractionResult)["format"]["schema"]
    payload = {"model": model(), "max_tokens": 8192, "stream": False,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": [
            {"type": "text", "text": "Проаналізуй товар. Контекст: " + context(draft, instruction)},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(image).decode()}}]}],
        "response_format": {"type": "json_schema", "json_schema": {"name": "pcm_product", "strict": True, "schema": grammar}},
        "provider": {"require_parameters": True}}
    try:
        response = await request_openrouter(payload)
    except RetryableOpenRouter:
        fail(503, "OpenRouter: ліміт або тимчасове перевантаження. Квиток повернуто; спробуйте пізніше")
    try:
        choice = response["choices"][0]
        if choice["finish_reason"] != "stop" or choice["message"].get("refusal"):
            fail(502, "OpenRouter не завершив розпізнавання товару")
        text = choice["message"]["content"]
        if not isinstance(text, str):
            raise ValueError()
    except (KeyError, IndexError, TypeError, ValueError):
        fail(502, "OpenRouter повернув порожній або некоректний результат")
    return parse_result(text, draft, "OpenRouter")
