from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openpyxl import Workbook


class FoksExporter:
    def __init__(self, export_dir: str | Path = "exports"):
        self.export_dir = Path(export_dir)
        self.export_dir.mkdir(parents=True, exist_ok=True)

    def export_products(self, products: list[dict[str, Any]], filename: str | None = None) -> Path:
        if filename is None:
            filename = f"SKU_PRIM_READY_{datetime.now(UTC).replace(tzinfo=None).date()}.xlsx"
        path = self.export_dir / filename

        wb = Workbook()
        ws = wb.active
        headers = ["sku", "offer_id", "ean", "brand", "name", "price", "stock", "height_cm", "width_cm", "length_cm", "weight_kg", "category", "description", "image_url"]
        # collect all attribute keys
        attr_keys = set()
        for p in products:
            for k in p.get("approved_attributes", {}).keys():
                attr_keys.add(k)
        attr_keys = sorted(attr_keys)
        headers.extend(attr_keys)
        ws.append(headers)

        for p in products:
            row = [p.get(field, "") for field in headers[:14]]
            approved = p.get("approved_attributes", {})
            for k in attr_keys:
                row.append(approved.get(k) if approved.get(k) is not None else "")
            ws.append(row)

        wb.save(path)
        return path
