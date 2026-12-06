"""Prom's documented XLSX import format, sent through its multipart public API."""
from decimal import Decimal, InvalidOperation
from io import BytesIO
import json
import re
from urllib.parse import urlsplit

import httpx
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

from app.services.prom_integration import PromError, PromIntegration

BASE_HEADERS = ["Код_товару", "Назва_позиції", "Назва_позиції_укр", "Опис", "Опис_укр", "Тип_товару", "Ціна", "Валюта", "Одиниця_виміру", "Посилання_зображення", "Ідентифікатор_товару", "Унікальний_ідентифікатор", "Ідентифікатор_підрозділу", "Номер_групи", "Пошукові_запити", "Пошукові_запити_укр", "Код_маркування_(GTIN)"]
TRIPLE = ["Назва_Характеристики", "Одиниця_виміру_Характеристики", "Значення_Характеристики"]
TECHNICAL = {"in_stock", "stock_quantity", "prom_original_name", "prom_external_id", "prom_product_id", "prom_category_id", "prom_group_id", "prom_characteristics_unavailable"}
ALIASES = {"brand": "Виробник", "color": "Колір", "material": "Матеріал", "style": "Стиль"}


def characteristics(attributes):
    result, names = [], set()
    for key, value in attributes.items():
        if key in TECHNICAL:
            continue
        name, unit = ALIASES.get(key, key), ""
        if name in names:
            raise PromError(f"Характеристика {name} повторюється після зіставлення назв")
        names.add(name)
        if isinstance(value, dict):
            if set(value) - {"value", "unit"} or "value" not in value:
                raise PromError(f"Характеристика {name}: для Prom потрібні value та необов’язкова unit")
            unit, value = value.get("unit", ""), value["value"]
            if not isinstance(unit, str):
                raise PromError(f"Характеристика {name}: одиниця виміру має бути текстом")
        values = value if isinstance(value, list) else [value]
        if any(isinstance(v, (dict, list)) for v in values):
            raise PromError(f"Характеристика {name}: вкладені об’єкти не підтримуються Prom")
        content = " | ".join("Так" if v is True else "Ні" if v is False else str(v) for v in values if v is not None)
        if content:
            result.append([name, unit, content])
    return result


def product_row(card):
    sku = card["sku"]
    if len(sku) > 25 or not re.fullmatch(r"[\w ./-]+", sku, flags=re.UNICODE):
        raise PromError(f"{sku}: артикул Prom має містити до 25 літер, цифр або знаків пробілу, _, -, ., /")
    try:
        price = Decimal(str(card.get("price")))
        if not price.is_finite() or not Decimal("0.01") <= price <= Decimal("9999999999"):
            raise ValueError()
    except (InvalidOperation, ValueError):
        raise PromError(f"{sku}: ціна Prom має бути від 0,01 до 9 999 999 999") from None
    attrs, locales = card.get("attributes", {}), card.get("translations", {})
    uk, ru = locales.get("uk", {}), locales.get("ru", {})
    title, description = uk.get("title") or card["title"], uk.get("description") or card.get("description", "")
    ru_title, ru_description = ru.get("title") or card["title"], ru.get("description") or card.get("description", "")
    if max(len(description), len(ru_description)) > 12160:
        raise PromError(f"{sku}: опис перевищує межу 12 160 символів формату Prom")
    if not description.strip():
        raise PromError(f"{sku}: заповніть опис перед експортом Prom")
    images = card.get("image_urls", [])
    for value in images:
        url = urlsplit(value)
        if url.scheme not in {"https", "http"} or not url.hostname or url.username or url.password or url.hostname in {"localhost", "127.0.0.1", "::1"}:
            raise PromError(f"{sku}: Prom потрібні публічні URL фото; приватні файли спочатку опублікуйте")
    category_id = str(attrs.get("prom_category_id") or "")
    remote_id = str(card.get("prom_product_id") or attrs.get("prom_product_id") or "")
    if not category_id and not remote_id:
        from app.services.attribute_catalog import catalog
        matches = [c for c in catalog()["categories"] if c["name"].casefold() == card.get("category", "").casefold()]
        if len(matches) == 1:
            category_id = matches[0]["id"]
        else:
            raise PromError(f"{sku}: для нового товару оберіть категорію Prom у довіднику характеристик")
    for value in (category_id, remote_id):
        if value and (not value.isascii() or not value.isdecimal() or not 1 <= int(value) <= 9223372036854775807):
            raise PromError(f"{sku}: некоректний ID категорії або товару Prom")
    external_id = str(attrs.get("prom_external_id") or sku)
    if len(external_id) > 255:
        raise PromError(f"{sku}: зовнішній ідентифікатор Prom перевищує 255 символів")
    keywords = ", ".join(card.get("seo_tags", []))
    if len(keywords) > 1024:
        raise PromError(f"{sku}: пошукові запити Prom перевищують 1024 символи")
    row = [sku, ru_title, title, ru_description, description, "r", str(price), card.get("currency", "UAH"), "шт.",
        ", ".join(images), external_id, remote_id, category_id, str(attrs.get("prom_group_id") or ""), keywords, keywords, card.get("barcode", "")]
    return row, characteristics(attrs)


def workbook(cards):
    if not 1 <= len(cards) <= 50:
        raise PromError("Одна операція API-імпорту PCM підтримує від 1 до 50 товарів")
    prepared = [product_row(card) for card in cards]
    count = max(len(attrs) for _, attrs in prepared)
    if len(BASE_HEADERS) + 3 * count > 512:
        raise PromError("Файл Prom перевищує локальну межу 512 колонок; зменште кількість характеристик")
    book = Workbook()
    try:
        sheet = book.active
        sheet.title = "Export Products Sheet"
        sheet.append(BASE_HEADERS + TRIPLE * count)
        for row, attrs in prepared:
            sheet.append(row + [cell for triple in attrs for cell in triple])
        for row in sheet:
            for cell in row:
                if isinstance(cell.value, str):
                    if len(cell.value) > 32767:
                        raise PromError("Поле перевищує межу комірки XLSX")
                    cell.data_type = "s"  # Preserve zero-padded IDs and never execute formulas.
        for cell in sheet[1]:
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="0F766E")
        sheet.freeze_panes = "A2"
        book.create_sheet("Export Groups Sheet").append(["Номер_групи", "Назва_групи", "Назва_групи_укр", "Ідентифікатор_групи", "Номер_батьківської_групи"])
        output = BytesIO()
        book.save(output)
        return output.getvalue()
    finally:
        book.close()


async def push(token, cards):
    from starlette.concurrency import run_in_threadpool
    content = await run_in_threadpool(workbook, cards)
    fields = ["name", "description", "price", "keywords", "attributes"]
    if all(card.get("image_urls") for card in cards):
        fields.append("images_urls")
    elif any(card.get("image_urls") for card in cards):
        raise PromError("Розділіть товари з фото та без фото на окремі експорти, щоб не очистити наявні зображення")
    async with httpx.AsyncClient(follow_redirects=False, trust_env=False) as client:
        data = await PromIntegration(token).request(client, "POST", "/products/import_file",
            files={"file": ("PCM-Prom.xlsx", content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            data={"data": json.dumps({"mark_missing_product_as": "none", "only_update": False, "updated_fields": fields})})
    identifier = data.get("id")
    if data.get("status") != "success" or isinstance(identifier, bool) or not str(identifier).isascii() or not str(identifier).isdecimal():
        raise PromError("Prom не повернув підтверджений ID фонового імпорту", status="unknown")
    return {"status": "pending", "import_id": str(identifier), "message": "Prom прийняв XLSX через API. Публікацію ще не підтверджено; перевірте результат імпорту"}
