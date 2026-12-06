"""Build a traceable snapshot of Prom's public recommended-attribute workbook."""
from datetime import datetime, UTC
import hashlib
import json
from pathlib import Path
import urllib.request

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parent.parent
SOURCE = "https://prom.ua/cloud-cgi/static/support/prom/recommended-attributes.xlsx"


def main():
    path = ROOT / ".runtime/prom-recommended-attributes.xlsx"
    path.parent.mkdir(exist_ok=True)
    with urllib.request.urlopen(SOURCE, timeout=30) as response:
        data = response.read(5 * 1024 * 1024 + 1)
    if len(data) > 5 * 1024 * 1024:
        raise ValueError("Source workbook exceeds the allowed size")
    path.write_bytes(data)
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        translations = {str(row[0]): row for row in list(workbook.worksheets[1].values)[1:] if row[0]}
        categories, names = [], set()
        for row in list(workbook.worksheets[0].values)[1:]:
            if not row[0] or not row[1]:
                continue
            attrs = list(dict.fromkeys(str(value).strip() for value in row[2:] if value))
            names.update(attrs)
            ru = translations.get(str(row[0]), (None, ""))
            categories.append({"id": str(row[0]), "name": str(row[1]).strip(), "name_ru": str(ru[1] or ""), "attributes": attrs})
    finally:
        workbook.close()
    record = {"source_url": SOURCE, "source_sha256": hashlib.sha256(data).hexdigest(),
        "retrieved_at": datetime.now(UTC).replace(tzinfo=None).isoformat(), "scope": "recommended attributes, not full category validation rules or value dictionaries",
        "category_count": len(categories), "attribute_count": len(names),
        "attributes": sorted(names, key=str.casefold), "categories": categories}
    target = ROOT / "app/data/prom_attribute_catalog.json"
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    print(f"Prom snapshot: {len(categories)} categories, {len(names)} distinct Ukrainian attribute names")


if __name__ == "__main__":
    main()
