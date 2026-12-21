from __future__ import annotations

import base64
import asyncio
import json

import httpx
from fastapi import HTTPException
from pydantic import ValidationError

from app.config import settings
from app.schemas.generation import CannotGenerate, DomainDecision, GeneratedCard, GenerationCapabilities, GenerationResult
from app.schemas.saas import CardInput, GenerationOptions
from app.services.ai.anthropic_client import RateLimited, RetryableAIError, request_claude, retired_model
from app.services.ai.product_generation import GenerationError, parse_ai_json
from app.services.ai.prompts import COPILOT_SYSTEM, DOMAIN_SYSTEM, PRODUCT_SYSTEM, REFUSAL, SYSTEM
from app.services.ai.structured import json_format, provider_schema
from app.services.security import fail

TOOLS = [
    {"name": "reply", "description": "Відповідь або відмова щодо запиту", "input_schema": {"type": "object", "properties": {"message": {"type": "string"}}, "required": ["message"], "additionalProperties": False}},
    {"name": "navigate", "description": "Відкрити один розділ PIM лише за явним проханням користувача. products — каталог, inventory — склади та залишки, billing — тарифи, library — бібліотека знань, settings — профіль та налаштування, logs — журнал. Не змінює дані та не відкриває зовнішні адреси. Для запитання про розділ або кількох дій використовуй reply.", "input_schema": {"type": "object", "properties": {"route": {"type": "string", "enum": ["products", "inventory", "billing", "library", "settings", "logs", "achievements"]}}, "required": ["route"], "additionalProperties": False}},
    {"name": "open_workspace", "description": "Відкрити форму нового робочого простору; сам простір не створювати", "input_schema": {"type": "object", "properties": {}, "additionalProperties": False}},
]
TOOLS = [{**tool, "strict": True, "input_schema": provider_schema(tool["input_schema"])} for tool in TOOLS]


def capabilities(*, is_guest: bool) -> GenerationCapabilities:
    reason, message = None, "Налаштування Claude задано. Готові картки потребують вашої перевірки."
    if not settings.anthropic_api_key:
        reason, message = "missing_key", "AI ще не підключено. Адміністратор має додати ключ Anthropic на сервері."
    elif retired_model():
        reason, message = "retired_model", "Claude 3.5 Sonnet більше недоступний. Адміністратор має вибрати підтримувану модель."
    elif not settings.run_workers:
        reason, message = "workers_disabled", "Обробник AI-завдань вимкнено. Зверніться до адміністратора."
    return GenerationCapabilities(model=settings.anthropic_model, configured=bool(settings.anthropic_api_key), ready=reason is None,
                                  reason=reason, message=message, max_images=min(5, settings.max_batch_images) if is_guest else settings.max_batch_images)


def _tool(data: dict, names: set[str], *, text_fallback: bool = False) -> tuple[str | None, dict]:
    blocks = data.get("content") if isinstance(data, dict) else None
    if not isinstance(blocks, list) or any(not isinstance(block, dict) for block in blocks):
        fail(502, "AI повернув некоректну структуру відповіді")
    calls = [block for block in blocks if block.get("type") == "tool_use"]
    if calls:
        if len(calls) != 1 or not isinstance(calls[0].get("name"), str) or calls[0].get("name") not in names or not isinstance(calls[0].get("input"), dict):
            fail(502, "AI повернув непередбачену або неоднозначну дію")
        return calls[0]["name"], calls[0]["input"].copy()
    if text_fallback:
        try:
            result = parse_ai_json("".join(block.get("text", "") for block in blocks if block.get("type") == "text"))
            if isinstance(result, dict):
                return None, result
        except (GenerationError, TypeError):
            pass
    fail(502, "AI повернув некоректний JSON або не завершив структуровану відповідь")


async def validate_domain(message: str, *, context: str) -> DomainDecision:
    try:
        data = await asyncio.wait_for(request_claude({"output_config": json_format(DomainDecision), "max_tokens": 256,
            "messages": [{"role": "user", "content": json.dumps({"context": context, "request": message}, ensure_ascii=False)}],
        }, system=DOMAIN_SYSTEM), timeout=90)
    except TimeoutError:
        fail(504, "AI не завершив перевірку теми вчасно. Спробуйте пізніше")
    except RetryableAIError:
        fail(503, "AI перевантажено після повторних спроб. Спробуйте пізніше")
    if data.get("stop_reason") == "refusal":
        fail(422, REFUSAL)
    _, values = _tool(data, {"classify_request"}, text_fallback=True)
    try:
        decision = DomainDecision.model_validate(values)
    except ValidationError:
        fail(502, "AI не зміг перевірити тему запиту. Спробуйте уточнити завдання")
    if not decision.allowed or (context == "product_generation" and decision.reason != "product"):
        fail(422, REFUSAL)
    return decision


async def validate_generation_request(options: GenerationOptions):
    if options.mode == "manual":
        await validate_domain(options.prompt, context="product_generation")


async def generate_card(image: bytes, options: GenerationOptions, sku: str) -> CardInput:
    task = {"mode": options.mode, "selected_fields": options.fields,
        "request": options.prompt if options.mode == "manual" else "Створи картку товару за фото",
        "rules": "Генеруй title/description/price лише якщо поле вибрано. Для інших залиш порожній рядок або null. Категорію та видимі атрибути додай без вигадування. Невідому ціну залиш null. Не повертай SKU, штрихкод, розміри, вагу або URL.",
    }
    try:
        data = await request_claude({"output_config": json_format(GenerationResult),
            "messages": [{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": base64.b64encode(image).decode()}},
                {"type": "text", "text": json.dumps(task, ensure_ascii=False)},
            ]}],
        }, system=PRODUCT_SYSTEM)
    except RetryableAIError:
        fail(503, "AI перевантажено після повторних спроб. Спробуйте пізніше")
    if data.get("stop_reason") == "refusal":
        fail(422, REFUSAL)
    name, result = _tool(data, {"product", "cannot_generate", "reply"}, text_fallback=True)
    if name is None and "outcome" in result:
        outcome = result.get("outcome")
        if set(result) != {"outcome", "product"} or not isinstance(outcome, str) or outcome not in {"product", "out_of_domain", "unrecognized_product"}:
            fail(502, "AI повернув некоректний результат розпізнавання")
        if outcome != "product":
            if result["product"] is not None:
                fail(502, "AI повернув суперечливий результат розпізнавання")
            fail(422, REFUSAL if outcome == "out_of_domain" else "Не вдалося впевнено розпізнати товар. Додайте чіткіше фото або уточніть завдання")
        if not isinstance(result["product"], dict):
            fail(502, "AI не повернув поля картки")
        result = result["product"].copy()
    if name == "reply":
        fail(422, REFUSAL if result.get("message") == REFUSAL else "Не вдалося розпізнати товар. Додайте чіткіше фото")
    error_code = result.get("error")
    if name == "cannot_generate" or (isinstance(error_code, str) and error_code in {"OUT_OF_DOMAIN", "PRODUCT_NOT_RECOGNIZED"}):
        if name == "cannot_generate":
            try:
                refusal = CannotGenerate.model_validate(result).reason
            except ValidationError:
                fail(502, "AI повернув некоректний код відмови")
        else:
            refusal = "out_of_domain" if result["error"] == "OUT_OF_DOMAIN" else "unrecognized_product"
        fail(422, REFUSAL if refusal == "out_of_domain" else "Не вдалося впевнено розпізнати товар. Додайте чіткіше фото або уточніть завдання")
    # Selection is enforced on the server even if the model ignores the checkboxes.
    for field, empty in (("title", ""), ("description", ""), ("price", None)):
        if field not in options.fields:
            result[field] = empty
    try:
        generated = GeneratedCard.model_validate(result)
        if ("title" in options.fields and not generated.title) or ("description" in options.fields and not generated.description):
            raise ValueError("Вибране поле порожнє")
        notes = generated.notes
        if generated.price is not None:
            notes = "Оцінка AI: ціну потрібно перевірити; це не підтверджена ринкова ціна. " + notes
        return CardInput(sku=sku, title=generated.title or "Новий товар", description=generated.description,
            category=generated.category, price=generated.price, currency="UAH", attributes=generated.attributes.model_dump(), notes=notes.strip()[:2000])
    except (ValidationError, ValueError, TypeError):
        fail(502, "AI-дані не пройшли перевірку структури. Спробуйте ще раз або уточніть завдання")


async def copilot(message: str, *, current_route: str = "products") -> dict:
    try:
        decision = await validate_domain(message, context="pim_assistant")
    except HTTPException as exc:
        if exc.status_code == 422 and exc.detail == REFUSAL:
            return {"action": "reply", "message": REFUSAL}
        raise
    # A product question may receive a reply; only an explicit navigation intent
    # exposes tools that change the application view.
    tools = TOOLS if decision.reason == "navigation" else [tool for tool in TOOLS if tool["name"] == "reply"]
    try:
        data = await request_claude({"tools": tools, "tool_choice": {"type": "auto", "disable_parallel_tool_use": True}, "messages": [{"role": "user", "content": json.dumps({"current_route": current_route, "request": message}, ensure_ascii=False)}]}, system=COPILOT_SYSTEM)
    except RetryableAIError:
        fail(503, "AI перевантажено. Спробуйте пізніше")
    if data.get("stop_reason") == "refusal":
        return {"action": "reply", "message": REFUSAL}
    name, values = _tool(data, {tool["name"] for tool in tools})
    if name == "navigate" and set(values) == {"route"} and isinstance(values["route"], str) and values["route"] in {"products", "inventory", "billing", "library", "settings", "logs", "achievements"}:
        return {"action": "navigate", "route": values["route"]}
    if name == "open_workspace" and not values:
        return {"action": "open_workspace"}
    if name == "reply" and set(values) == {"message"} and isinstance(values["message"], str) and values["message"].strip():
        return {"action": "reply", "message": values["message"][:4000]}
    fail(502, "Невідома дія AI")
