"""Map supplier columns into the existing CardInput, without erasing unmapped data."""
from collections import Counter
from decimal import Decimal, InvalidOperation
import json
import re
import unicodedata

from pydantic import ValidationError
from sqlalchemy import select, update

from app.models.saas import Card
from app.models.supplier_import import SupplierImportRow
from app.schemas.saas import CardInput
from app.services.saas_core import card_data
from app.services.security import fail

FIELDS = {
    "sku": ("Артикул / SKU", ["sku", "артикул", "артикул товару", "article", "vendorcode", "код товару", "код товара", "@id", "id"]),
    "title": ("Назва", ["назва", "назва товару", "название", "наименование", "title", "name_ua", "nameuk", "name", "name_ru", "Назва_позиції_укр", "Название_позиции_укр", "Назва_позиції", "Название_позиции"]),
    "description": ("Опис", ["description_ua", "Опис_укр", "Описание_укр", "опис", "опис товару", "описание", "description", "description_ru"]),
    "price": ("Ціна", ["ціна", "цена", "price", "вартість", "priceuah"]),
    "currency": ("Валюта", ["валюта", "currency", "currencyid"]),
    "barcode": ("Штрихкод", ["штрихкод", "штрих код", "штрих-код", "barcode", "ean", "gtin"]),
    "category": ("Категорія", ["категорія", "категория", "category", "categoryid"]),
    "image_urls": ("Фото", ["фото", "зображення", "picture", "image_urls", "image_url", "images", "image", "фотографії", "Посилання_зображення", "Ссылка_изображения"]),
    "height_cm": ("Висота, см", ["висота", "height_cm", "висота шт., см", "высота шт., см", "height"]),
    "width_cm": ("Ширина, см", ["ширина", "width_cm", "ширина шт., см", "width"]),
    "length_cm": ("Довжина, см", ["довжина", "length_cm", "длина шт., см", "length"]),
    "weight_kg": ("Вага, кг", ["вага", "weight_kg", "вес шт. кг.", "weight"]),
    "notes": ("Примітки", ["примітки", "примечания", "notes", "Примітки / Помилки"]),
    "brand": ("Бренд", ["бренд", "brand", "vendor", "виробник", "manufacturer"]),
    "color": ("Колір", ["колір", "цвет", "color", "param:колір", "param:цвет"]),
    "material": ("Матеріал", ["матеріал", "материал", "material", "param:матеріал"]),
    "style": ("Стиль", ["стиль", "style", "param:стиль"]),
    "attributes": ("Усі характеристики · JSON", ["Характеристики Prom · JSON", "attributes", "атрибути", "характеристики", "атрибуты"]),
    "translations": ("Переклади · JSON", ["translations", "переклади", "переводы"]),
    "seo_tags": ("SEO-теги · JSON або список", ["seo_tags", "seo-теги", "пошукові_запити_укр", "поисковые_запросы_укр", "пошукові_запити", "поисковые_запросы"]),
    "marketplaces": ("Маркетплейси · JSON", ["marketplaces", "маркетплейси"]),
    "_format": ("Формат PCM · службове поле", ["PCM формат"]),
    "ru_title": ("Назва російською · Prom", ["Назва_позиції", "Название_позиции"]),
    "ru_description": ("Опис російською · Prom", ["Описание", "Опис"]),
}
NUMBERS = {"price", "height_cm", "width_cm", "length_cm", "weight_kg"}
ATTRIBUTES = {"brand", "color", "material", "style"}


def normalize_header(value: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", value).casefold())


def suggest_mapping(columns: list[dict]) -> dict:
    result = {}
    for field, (_, aliases) in FIELDS.items():
        for alias in aliases:
            match = next((column for column in columns if normalize_header(column["label"]) == normalize_header(alias)), None)
            if match:
                result[field] = match["key"]
                break
    for column in columns:
        label = column["label"]
        technical = {normalize_header(k): v for k, v in {
            "Унікальний_ідентифікатор": "prom_product_id", "Уникальный_идентификатор": "prom_product_id",
            "Ідентифікатор_товару": "prom_external_id", "Идентификатор_товара": "prom_external_id",
            "Ідентифікатор_підрозділу": "prom_category_id", "Идентификатор_подраздела": "prom_category_id",
            "Номер_групи": "prom_group_id", "Номер_группы": "prom_group_id"}.items()}
        if normalize_header(label) in technical:
            result["attribute:" + technical[normalize_header(label)]] = column["key"]
        for prefix in ("param:", "attribute:", "Характеристика:", "Характеристика · "):
            if label.casefold().startswith(prefix.casefold()) and label[len(prefix):].strip():
                result["attribute:" + label[len(prefix):].strip()] = column["key"]
                break
    return result


def decimal_value(value: str) -> str:
    value = re.sub(r"[\s\u00a0\u202f]", "", value)
    if "," in value and "." in value:
        decimal = "," if value.rfind(",") > value.rfind(".") else "."
        value = value.replace("." if decimal == "," else ",", "").replace(decimal, ".")
    else:
        value = value.replace(",", ".")
    try:
        number = Decimal(value)
    except InvalidOperation:
        raise ValueError("потрібне число без позначення валюти") from None
    if not number.is_finite():
        raise ValueError("потрібне скінченне число")
    return str(number)


def source_values(row, mapping: dict) -> dict:
    result = {field: row.raw[int(column[1:])].strip() for field, column in mapping.items()}
    if result.get("_format") == "pcm-v2-csv":
        # Only our versioned CSV reverses formula protection; third-party text stays literal.
        result = {key: value[1:] if value.startswith("'") else value for key, value in result.items()}
    return result


def validation_message(exc: ValidationError) -> str:
    messages = []
    for error in exc.errors()[:4]:
        field = str(error["loc"][0])
        label = FIELDS.get(field, (field, []))[0]
        kind, context = error["type"], error.get("ctx", {})
        detail = (f"максимум {context['max_length']} символів" if kind == "string_too_long" else
                  "значення не може бути від’ємним" if kind == "greater_than_equal" else
                  "забагато цифр або знаків після коми" if kind.startswith("decimal_") else
                  "потрібне непорожнє значення" if kind in {"string_too_short", "missing"} else
                  "некоректне значення")
        messages.append(f"{label}: {detail}")
    return "; ".join(messages)


def card_input(existing: Card | None) -> dict:
    if not existing:
        return {}
    values = card_data(existing)
    return {field: values[field] for field in CardInput.model_fields}


def build_data(values: dict, existing: Card | None, currency: str) -> dict:
    result = card_input(existing)
    attributes = dict(result.get("attributes", {}))
    if values.get("attributes"):
        document = parse_document(values["attributes"], dict, "Характеристики")
        attributes.update(document)
    for field, value in values.items():
        if not value:
            continue  # Blank cells never erase existing fields.
        if field in {"attributes", "_format"}:
            continue
        if field.startswith("attribute:"):
            attributes[field[10:]] = value
        elif field in ATTRIBUTES:
            attributes[field] = value
        elif field in {"translations", "marketplaces"}:
            result[field] = parse_document(value, dict, FIELDS[field][0])
        elif field in {"ru_title", "ru_description"}:
            continue
        elif field == "seo_tags":
            result[field] = parse_document(value, list, "SEO") if value.startswith("[") else [part.strip() for part in re.split(r"[,;\n]", value) if part.strip()]
        elif field in NUMBERS:
            try:
                result[field] = decimal_value(value)
            except ValueError as exc:
                raise ValueError(f"{FIELDS[field][0]}: {exc}") from None
        elif field == "image_urls":
            result[field] = parse_document(value, list, "Фото") if value.startswith("[") else list(dict.fromkeys(part.strip() for part in re.split(r"[\n;|]+|,\s*(?=https?://)", value) if part.strip()))
        else:
            result[field] = value.upper() if field == "currency" else value
    if not existing:
        result.setdefault("currency", currency)
    result["attributes"] = attributes
    if any(key in values for key in ("attribute:prom_category_id", "attribute:prom_product_id")):
        from app.services.rich_text import plain_text
        translations = dict(result.get("translations", {}))
        full_title = result.get("title", "")
        if len(full_title) > 60:
            attributes["prom_original_name"] = full_title
            result["title"] = full_title[:60]
            result["notes"] = (result.get("notes", "") + "\nНазву скорочено до 60 символів; повна — у prom_original_name").strip()
        translations["uk"] = {"title": result.get("title", ""), "description": result.get("description", "")}
        if values.get("ru_title") or values.get("ru_description"):
            translations["ru"] = {"title": values.get("ru_title", "")[:60], "description": values.get("ru_description", "")}
        result["translations"] = translations
        text = plain_text(result.get("description", ""))
        if len(text) > 4000:
            result["notes"] = (result.get("notes", "") + "\nРозширений опис збережено у перекладі uk").strip()
        result["description"] = text[:4000]
    if not result.get("category") and attributes.get("prom_category_id"):
        from app.services.attribute_catalog import catalog
        category = next((c for c in catalog()["categories"] if c["id"] == str(attributes["prom_category_id"])), None)
        if category:
            result["category"] = category["name"]
    try:
        return CardInput.model_validate(result).model_dump(mode="json")
    except ValidationError as exc:
        raise ValueError(validation_message(exc)) from None


def parse_document(value, kind, label):
    try:
        data = json.loads(value, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (ValueError, TypeError, RecursionError):
        raise ValueError(f"{label}: некоректний JSON") from None
    if not isinstance(data, kind):
        raise ValueError(f"{label}: очікується JSON {'об’єкт' if kind is dict else 'масив'}")
    return data


def prepare_preview(db, workspace_id: str, job, payload) -> dict:
    keys = {column["key"] for column in job.columns}
    if not payload.mapping.get("sku") or any(column not in keys for column in payload.mapping.values()):
        fail(422, "Оберіть колонку SKU та перевірте зіставлення колонок")
    if payload.mode != "update_only" and not payload.mapping.get("title"):
        fail(422, "Для додавання товарів потрібна колонка назви")
    rows = list(db.scalars(select(SupplierImportRow).where(SupplierImportRow.import_id == job.id).order_by(SupplierImportRow.row_number)))
    values_by_id = {row.id: source_values(row, payload.mapping) for row in rows}
    counts = Counter(values["sku"] for values in values_by_id.values() if values.get("sku"))
    cards, skus = {}, list(counts)
    for offset in range(0, len(skus), 400):
        cards.update({card.sku: card for card in db.scalars(select(Card).where(Card.workspace_id == workspace_id, Card.sku.in_(skus[offset:offset + 400])).execution_options(include_deleted=True))})
    summary = {"create": 0, "update": 0, "skip": 0, "error": 0}
    updates = []
    for row in rows:
        values = values_by_id[row.id]
        sku, action, message, data = values.get("sku", ""), "error", "", {}
        existing = cards.get(sku)
        try:
            if existing and existing.deleted_at:
                raise ValueError("SKU зарезервовано товаром у кошику. Спочатку відновіть його або змініть SKU")
            if not sku or len(sku) > 100 or any(ord(char) < 32 for char in sku):
                raise ValueError("SKU має містити від 1 до 100 символів без керівних знаків")
            if counts[sku] > 1:
                raise ValueError("SKU повторюється у файлі. Залиште один запис для цього товару")
            mapped_errors = [row.source_errors[column] for column in payload.mapping.values() if column in row.source_errors]
            if mapped_errors:
                raise ValueError(mapped_errors[0])
            if existing and payload.mode == "create_only":
                action, message = "skip", "SKU вже є в каталозі; режим додавання не змінює його"
            elif not existing and payload.mode == "update_only":
                action, message = "skip", "SKU відсутній у каталозі; режим оновлення не створює товар"
            else:
                data = build_data(values, existing, payload.currency)
                action = "update" if existing else "create"
                message = "Оновлення за SKU" if existing else "Новий товар"
        except ValueError as exc:
            message = str(exc)
        summary[action] += 1
        updates.append({"id": row.id, "sku": sku[:100], "data": data or {key: value for key, value in values.items() if key in {"sku", "title", "barcode"}},
                        "action": action, "status": "error" if action == "error" else "skipped" if action == "skip" else "pending",
                        "message": message, "card_id": existing.id if existing else None, "expected_version": existing.version if existing else None})
    for offset in range(0, len(updates), 500):
        db.execute(update(SupplierImportRow), updates[offset:offset + 500])
    job.mapping, job.mode, job.currency = payload.mapping, payload.mode, payload.currency
    job.summary, job.status, job.revision = summary, "ready", job.revision + 1
    return summary
