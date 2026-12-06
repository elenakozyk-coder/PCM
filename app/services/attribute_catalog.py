"""Read-only category recommendations; product attributes themselves remain unrestricted."""
from functools import lru_cache
import json
from pathlib import Path


@lru_cache(maxsize=1)
def catalog():
    return json.loads((Path(__file__).resolve().parents[1] / "data/prom_attribute_catalog.json").read_text(encoding="utf-8"))


def search(q="", category_id="", limit=30):
    data = catalog()
    query = q.casefold().strip()
    categories = [c for c in data["categories"] if (not category_id or c["id"] == category_id)
        and (not query or query in c["name"].casefold() or query in c["name_ru"].casefold() or query == c["id"])]
    attributes = [name for name in data["attributes"] if not query or query in name.casefold()]
    return {"source": "Prom.ua · рекомендовані характеристики", "source_url": data["source_url"],
        "retrieved_at": data["retrieved_at"], "category_count": data["category_count"], "attribute_count": data["attribute_count"],
        "categories": categories[:limit], "attributes": attributes[:limit], "custom_attributes_allowed": True,
        "recommended_only": True}
