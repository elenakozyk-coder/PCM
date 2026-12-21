"""Route explicit commands locally; use Claude only for eligible AI requests."""
import asyncio
import re
import unicodedata
from typing import get_args

from pydantic import TypeAdapter, ValidationError

from app.config import settings
from app.schemas.copilot import AppRoute, CopilotCapabilities, CopilotInput, CopilotResponse
from app.services import claude
from app.services.ai.anthropic_client import retired_model
from app.services.security import fail

ROUTES = list(get_args(AppRoute))
ROUTE_NAMES = {
    "achievements": {"досягнення", "нагороди", "рейтинг", "achievements", "leaderboard"},
    "products": {"каталог", "каталог товарів", "товари", "товарів", "товары", "каталог товаров", "products", "catalog", "catalogue"},
    "inventory": {"склад", "склади", "залишки", "склади та залишки", "облік запасів", "inventory", "warehouse", "warehouses", "stock"},
    "billing": {"тариф", "тарифи", "тарифів", "тариф і підписка", "підписка", "підписку", "білінг", "тарифы", "подписка", "подписку", "billing", "pricing", "plans", "subscription", "subscriptions"},
    "settings": {"налаштування", "налаштування профілю", "профіль", "профілю", "настройки", "настройки профиля", "профиль", "settings", "profile", "profile settings"},
    "library": {"бібліотека знань", "бібліотеку знань", "бібліотеки знань", "бібліотека", "бібліотеку", "довідка", "довідку", "онбординг", "библиотека знаний", "библиотеку знаний", "knowledge library", "library", "onboarding"},
    "logs": {"журнал", "журнал операцій", "журналу операцій", "логи", "лог", "журнал операций", "logs", "operation logs", "activity log"},
}
_HELP = "Доступні команди навігації: «Відкрий каталог», «Відкрий склади», «Відкрий тарифи», «Відкрий налаштування профілю», «Покажи журнал», «Відкрий бібліотеку знань», «Додай робочий простір». Надішліть одну команду або оберіть швидку дію."
_HELP_COMMANDS = {"допомога", "команди", "що ти вмієш", "що ти вмієш робити", "помощь", "help", "commands"}
_VERB = r"(?:(?:відкрий|відкрити|покажи|показати|перейди|перейти|перемкни|переключи|перекинь|переведи|открой|открыть|перейти|переключи)(?: (?:мене|меня))?(?: (?:до|на|у|в))?|open|show(?: me)?|go to|take me to|navigate to) "
_WORKSPACE = re.compile(r"(?:(?:додай|додати|створи|створити) (?:новий )?(?:робочий )?простір|(?:добавь|создай) (?:новое )?(?:рабочее )?пространство|(?:add|create) (?:a )?(?:new )?workspace|(?:відкрий|покажи) форму нового (?:робочого )?простору|open (?:the )?new workspace form)")
_RESPONSE = TypeAdapter(CopilotResponse)


def resolve_local_command(message: str) -> dict | None:
    # Match the entire command: a keyword inside prose, negation or a mixed
    # request must never execute an action accidentally.
    text = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", message).casefold()).strip()
    text = re.sub(r"^(?:будь ласка|пожалуйста|please)[, ]+", "", text)
    text = re.sub(r"[, ]+(?:будь ласка|пожалуйста|please)[.!?]*$", "", text)
    text = text.rstrip(".!?").strip()
    if text in _HELP_COMMANDS:
        return {"action": "reply", "message": _HELP}
    if _WORKSPACE.fullmatch(text):
        return {"action": "open_workspace"}
    target = re.sub("^" + _VERB, "", text)
    target = re.sub(r"^(?:розділ|сторінку|сторінки|раздел|страницу|the) ", "", target)
    for route, aliases in ROUTE_NAMES.items():
        if target in aliases:
            return {"action": "navigate", "route": route}
    return None


def capabilities(*, is_guest: bool, mcp_enabled: bool) -> CopilotCapabilities:
    reason = None
    if not settings.anthropic_api_key:
        reason = "missing_key"
    elif retired_model():
        reason = "retired_model"
    elif not (is_guest or mcp_enabled):
        reason = "access_disabled"
    message = (
        "Швидкі команди працюють без AI. Для довільних запитів Claude ще не підключено."
        if reason in {"missing_key", "retired_model"} else
        "Швидкі команди доступні. Розширений AI-режим можна увімкнути в налаштуваннях тарифу."
        if reason == "access_disabled" else
        "Швидкі команди виконуються одразу. Інші запити про товари та PIM обробляє Claude."
    )
    return CopilotCapabilities(mode="local" if reason else "claude", reason=reason, message=message,
                               can_create_workspace=not is_guest, routes=ROUTES)


def validate_action(value: dict, *, source: str, is_guest: bool):
    try:
        result = _RESPONSE.validate_python({**value, "source": source})
    except (ValidationError, TypeError):
        fail(502, "Помічник повернув непідтримувану дію. Спробуйте уточнити команду")
    if result.action == "open_workspace" and is_guest:
        return _RESPONSE.validate_python({"action": "reply", "source": source,
            "message": "У пробному режимі створення додаткових просторів недоступне. Увійдіть у зареєстрований акаунт, щоб додати простір."})
    return result


async def respond(payload: CopilotInput, *, local: dict | None, mode: str, is_guest: bool):
    if local is not None:
        return validate_action(local, source="local", is_guest=is_guest)
    if mode == "local":
        return validate_action({"action": "reply", "message": "Цю команду не розпізнано. " + _HELP}, source="local", is_guest=is_guest)
    try:
        result = await asyncio.wait_for(claude.copilot(payload.message, current_route=payload.current_route), timeout=120)
    except TimeoutError:
        fail(504, "Помічник не відповів вчасно. Спробуйте коротшу команду або скористайтеся швидкою дією")
    return validate_action(result, source="claude", is_guest=is_guest)
