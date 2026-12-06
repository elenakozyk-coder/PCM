"""Streaming YML snapshot builder; never fetch external images or invent stock."""
from collections import Counter
import gzip
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
from xml.etree.ElementTree import Element, SubElement, tostring

from sqlalchemy import select

from app.config import settings
from app.models.ai_economy import ProductAsset
from app.models.saas import Card
from app.services.product_assets import ASSET_URL, PRIVATE_DIR

MAX_XML_BYTES = 180 * 1024 * 1024


def clean(value):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", str(value))


def external(value):
    from urllib.parse import urlsplit
    try:
        url = urlsplit(value)
        return url.scheme in {"http", "https"} and bool(url.hostname) and not url.username and not url.password
    except (TypeError, ValueError):
        return False


def category_id(name):
    return str(int(hashlib.sha256(name.encode()).hexdigest()[:15], 16))


def public_url(feed, token):
    return f"{settings.public_url.rstrip('/')}/public/feeds/{feed.id}/{token}.xml"


def build(db, workspace, feed, token, now):
    query = select(Card).where(Card.workspace_id == workspace.id)
    if feed.destination != "generic":
        query = query.where(Card.marketplaces[feed.destination].as_boolean().is_(True))
    names = db.scalars(query.with_only_columns(Card.category).distinct())
    categories = sorted({name.strip() for name in names if name and name.strip()})
    reasons, warnings, examples, image_ids = Counter(), Counter(), [], set()
    included = total = size = 0
    output = BytesIO()
    with gzip.GzipFile(fileobj=output, mode="wb", mtime=0, compresslevel=5) as compressed:
        def write(data):
            nonlocal size
            size += len(data)
            if size > MAX_XML_BYTES:
                raise ValueError("XML перевищує 180 МіБ. Розподіліть товари між каналами")
            compressed.write(data)
        write(b'<?xml version="1.0" encoding="utf-8"?>\n')
        root = Element("yml_catalog", date=now.strftime("%Y-%m-%d %H:%M"))
        shop = SubElement(root, "shop")
        SubElement(shop, "name").text = clean(workspace.name)
        SubElement(shop, "company").text = clean(workspace.name)
        currencies = SubElement(shop, "currencies")
        SubElement(currencies, "currency", id=feed.currency, rate="1")
        catalogue = SubElement(shop, "categories")
        for name in categories:
            SubElement(catalogue, "category", id=category_id(name)).text = clean(name)
        prefix = tostring(root, encoding="utf-8", short_empty_elements=False)
        write(prefix.removesuffix(b"</shop></yml_catalog>")); write(b"<offers>")
        from sqlalchemy import case, func
        from app.models.inventory import ProductVariant
        from app.services.stock_sync import active_totals
        inventory = active_totals(workspace.id)
        inventory_query = query.outerjoin(ProductVariant, (ProductVariant.card_id == Card.id) & (ProductVariant.workspace_id == workspace.id)).outerjoin(
            inventory, inventory.c.variant_id == ProductVariant.id).add_columns(case(
                (ProductVariant.id.is_not(None), func.coalesce(inventory.c.quantity, 0)), else_=None).label("pcm_quantity"))
        for card, pcm_quantity in db.execute(inventory_query.order_by(Card.id).execution_options(yield_per=200)):
            total += 1
            reason = None
            if card.status not in {"confirmed", "synced"}: reason = "Потрібне підтвердження товару"
            elif card.currency != feed.currency: reason = "Інша валюта"
            elif card.price is None or card.price <= 0: reason = "Немає додатної ціни"
            elif not card.category.strip(): reason = "Не вказана категорія"
            attributes = card.attributes or {}
            vendor = next((attributes[key].strip() for key in ("brand", "vendor", "Бренд", "Виробник") if isinstance(attributes.get(key), str) and attributes[key].strip()), None)
            if not reason and feed.destination in {"rozetka", "allo"} and not vendor:
                reason = "Не вказаний бренд / виробник"
            pictures, local_ids = [], set()
            if not reason:
                sources = card.image_urls or []
                if card.image_path and (PRIVATE_DIR / Path(card.image_path).name).is_file():
                    source_id = "card-" + card.id
                    pictures.append(f"{settings.public_url.rstrip('/')}/public/feeds/{feed.id}/{token}/images/{source_id}.jpg")
                    local_ids.add(source_id)
                for source in sources:
                    match = ASSET_URL.fullmatch(source)
                    if match and match[1] == workspace.id:
                        asset = db.get(ProductAsset, match[2])
                        if asset and asset.card_id == card.id and (PRIVATE_DIR / Path(asset.filename).name).is_file():
                            source_id = "asset-" + asset.id
                            pictures.append(f"{settings.public_url.rstrip('/')}/public/feeds/{feed.id}/{token}/images/{source_id}.jpg")
                            local_ids.add(source_id)
                    elif external(source):
                        pictures.append(source)
                if not pictures:
                    reason = "Немає доступного фото"
            if reason:
                reasons[reason] += 1
                if len(examples) < 10: examples.append({"sku": card.sku, "reason": reason})
                continue
            pictures = list(dict.fromkeys(pictures))[:10]
            image_ids.update(source_id for source_id in local_ids if any(f"/images/{source_id}.jpg" in picture for picture in pictures))
            quantity = int(pcm_quantity) if pcm_quantity is not None else attributes.get("stock_quantity")
            known_quantity = isinstance(quantity, int) and not isinstance(quantity, bool) and quantity >= 0
            in_stock = quantity > 0 if pcm_quantity is not None else (attributes.get("in_stock") if isinstance(attributes.get("in_stock"), bool) else (quantity > 0 if known_quantity else False))
            if known_quantity and quantity == 0: in_stock = False
            if not known_quantity and not isinstance(attributes.get("in_stock"), bool):
                warnings["Наявність невідома — передано «немає в наявності»"] += 1
            offer = Element("offer", id=card.sku, available="true" if in_stock else "false")
            if feed.destination == "prom": offer.set("selling_type", "r")
            uk = card.translations.get("uk", {}) if card.translations else {}
            ru = card.translations.get("ru", {}) if card.translations else {}
            fields = {"name": ru.get("title") or uk.get("title") or card.title, "name_ua": uk.get("title") or card.title,
                "vendorCode": card.sku, "price": str(card.price), "currencyId": feed.currency, "categoryId": category_id(card.category.strip()),
                "description": ru.get("description") or uk.get("description") or card.description,
                "description_ua": uk.get("description") or card.description}
            if vendor: fields["vendor"] = vendor
            if known_quantity: fields["stock_quantity"] = quantity
            if card.barcode: fields["barcode"] = card.barcode
            for field, value in fields.items(): SubElement(offer, field).text = clean(value)
            for picture in pictures: SubElement(offer, "picture").text = clean(picture)
            for name, value in attributes.items():
                if name.startswith("prom_") or name in {"in_stock", "stock_quantity"}: continue
                SubElement(offer, "param", name=clean(name)).text = clean(json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list, bool)) else value)
            write(tostring(offer, encoding="utf-8")); included += 1
        write(b"</offers></shop></yml_catalog>")
    return output.getvalue(), {"selected": total, "included": included, "excluded": total - included, "reasons": dict(reasons), "warnings": dict(warnings), "examples": examples, "xml_bytes": size}, sorted(image_ids)
