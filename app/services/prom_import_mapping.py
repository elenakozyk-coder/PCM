"""Read-only Prom fields mapped to the validated PCM draft contract."""
from app.schemas.saas import CardInput
from app.services.rich_text import plain_text, sanitize_html


def map_product(remote):
    identifier = str(remote["id"])
    warnings = []
    sku = remote.get("sku") or "PROM-" + identifier
    if not remote.get("sku"):
        warnings.append("У Prom немає SKU: призначено локальний PROM-ID. Для прямого API-оновлення спочатку задайте однаковий SKU у Prom і PCM")
    name = remote.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Prom: товар не має назви")
    if len(name) > 60:
        warnings.append("Назву Prom скорочено до 60 символів; повна назва збережена в характеристиці prom_original_name")
    attributes = {"prom_original_name": name, "prom_external_id": remote.get("external_id") or ""}
    for source, target in (("category", "prom_category_id"), ("group", "prom_group_id")):
        document = remote.get(source)
        if isinstance(document, dict) and isinstance(document.get("id"), int) and not isinstance(document["id"], bool):
            attributes[target] = str(document["id"])
    if isinstance(remote.get("attributes"), dict):
        attributes.update(remote["attributes"])
    else:
        attributes["prom_characteristics_unavailable"] = True
        warnings.append("Публічний API Prom не надає повного довідника характеристик. Для перенесення характеристик імпортуйте XLSX-експорт кабінету Prom")
    if isinstance(remote.get("in_stock"), bool):
        attributes["in_stock"] = remote["in_stock"]
    quantity = remote.get("quantity_in_stock")
    if isinstance(quantity, int) and not isinstance(quantity, bool) and quantity >= 0:
        attributes["stock_quantity"] = quantity
    names = remote.get("name_multilang") if isinstance(remote.get("name_multilang"), dict) else {}
    descriptions = remote.get("description_multilang") if isinstance(remote.get("description_multilang"), dict) else {}
    translations = {}
    for locale in ("uk", "ru"):
        title = names.get(locale, names.get("ua") if locale == "uk" else None) or (name if locale == "uk" else "")
        text = descriptions.get(locale, descriptions.get("ua") if locale == "uk" else None) or (remote.get("description") if locale == "uk" else "") or ""
        if not isinstance(title, str) or not isinstance(text, str):
            raise ValueError("Prom: некоректний формат перекладів")
        if len(text) > 18000:
            warnings.append(f"Опис {locale} скорочено до обсягу редактора; оригінал залишається у Prom")
        translations[locale] = {"title": title[:60], "description": sanitize_html(text[:18000])}
    description = plain_text(translations["uk"]["description"])
    if len(description) > 4000:
        warnings.append("Основний текст скорочено до 4000 символів; розширений опис збережено у вкладці UA/RU")
    images = [remote.get("main_image")]
    for image in remote.get("images") or []:
        images.append(image.get("url") if isinstance(image, dict) else image)
    images = list(dict.fromkeys(value for value in images if isinstance(value, str) and value.startswith(("https://", "http://"))))
    if len(images) > 20:
        warnings.append("Імпортовано перші 20 фотографій")
    group = remote.get("category") or remote.get("group") or {}
    category = (group.get("name") or group.get("caption") or "") if isinstance(group, dict) else ""
    keywords = remote.get("keywords") or ""
    if not isinstance(keywords, str):
        raise ValueError("Prom: некоректні SEO-ключі")
    tags = list(dict.fromkeys(tag.strip()[:100] for tag in keywords.split(",") if tag.strip()))[:100]
    card = CardInput(sku=sku, title=name[:60], description=description[:4000], translations=translations,
        category=category, price=remote.get("price"), currency=remote.get("currency") or "UAH", attributes=attributes,
        seo_tags=tags, marketplaces={"prom": True}, image_urls=images[:20], notes="\n".join(warnings))
    return card.model_dump(mode="json"), warnings
