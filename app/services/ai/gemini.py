"""Official Google GenAI SDK: async Vision, JSON Schema and bounded retries."""
from google import genai
from google.genai import errors, types
import httpx
import aiohttp
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_random_exponential

from app.config import settings
from app.schemas.magic import EditorDraft
from app.services.ai.vision_contract import SYSTEM_PROMPT, REFUSAL, context, parse_result, schema
from app.services.security import fail


class RetryableGemini(Exception):
    pass


def ensure_provider():
    if not settings.gemini_api_key.get_secret_value():
        fail(503, "Gemini ще не підключено. Додайте GEMINI_API_KEY до серверного .env. Ручне редагування доступне.")
    if settings.gemini_model.startswith(("gemini-1.5", "gemini-2.0")):
        fail(503, "Цю модель Gemini вже вимкнено. Використайте чинну Flash-модель у GEMINI_MODEL")


def sdk_client():
    # Explicit server endpoint and retry budget; no silent Vertex/proxy fallback.
    return genai.Client(api_key=settings.gemini_api_key.get_secret_value(), vertexai=False,
        http_options=types.HttpOptions(base_url="https://generativelanguage.googleapis.com", api_version="v1beta",
            timeout=100_000, retry_options=types.HttpRetryOptions(attempts=1), async_client_args={"trust_env": False})).aio


@retry(retry=retry_if_exception_type(RetryableGemini), stop=stop_after_attempt(3), wait=wait_random_exponential(multiplier=1, max=8), reraise=True)
async def request_gemini(payload):
    try:
        async with sdk_client() as client:
            response = await client.models.generate_content(model=settings.gemini_model, contents=payload["contents"],
                config=types.GenerateContentConfig(system_instruction=payload["systemInstruction"],
                    response_mime_type="application/json", response_json_schema=schema(), max_output_tokens=8192))
    except errors.APIError as cause:
        if cause.code in {429, 500, 502, 503, 504}:
            raise RetryableGemini() from None
        fail(503 if cause.code in {400, 401, 403, 404} else 502, "Gemini не прийняв запит. Перевірте ключ, модель та права доступу")
    except (httpx.RequestError, aiohttp.ClientError, TimeoutError):
        fail(503, "Зв’язок із Gemini перервано. Резерв квитка буде повернуто")
    return response.model_dump(mode="json", by_alias=True, exclude_none=True)


async def extract(image: bytes, draft: EditorDraft, instruction=""):
    ensure_provider()
    # The SDK encodes typed binary Parts as inlineData.
    payload = {"systemInstruction": SYSTEM_PROMPT,
        "contents": [types.Content(role="user", parts=[types.Part.from_text(text="Проаналізуй товар на фото. Контекст: " + context(draft, instruction)), types.Part.from_bytes(data=image, mime_type="image/jpeg")])]}
    try:
        response = await request_gemini(payload)
    except RetryableGemini:
        fail(503, "Gemini: ліміт Free Tier або тимчасове перевантаження. Квиток повернуто; спробуйте пізніше")
    try:
        candidate = response["candidates"][0]
        if candidate.get("finishReason", candidate.get("finish_reason")) != "STOP":
            fail(502, "Gemini не завершив розпізнавання. Завантажте чіткіше фото")
        text = "".join(part.get("text", "") for part in candidate["content"]["parts"] if not part.get("thought"))
    except (KeyError, IndexError, TypeError, AttributeError):
        fail(502, "Gemini повернув порожню або некоректну відповідь")
    return parse_result(text, draft, "Gemini")
