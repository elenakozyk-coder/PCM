from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openpyxl import Workbook


class RozetkaExporter:
    """Create a reviewable Rozetka-ready workbook from approved product data.

    The exact marketplace template remains configurable until a real Rozetka
    import template is provided. No marketplace API mutation happens here.
    """

    columns = [
        "Артикул",
        "Назва",
        "Бренд",
        "Ціна",
        "Наявність",
        "Висота, см",
        "Ширина, см",
        "Довжина, см",
        "Вага, кг",
        "Категорія",
        "Опис",
        "Фото",
    ]

    def __init__(self, export_dir: str | Path = "exports") -> None:
        self.export_dir = Path(export_dir)
        self.export_dir.mkdir(parents=True, exist_ok=True)

    def export_products(self, products: list[dict[str, Any]], filename: str | None = None) -> Path:
        filename = filename or f"ROZETKA_READY_{datetime.now(UTC).replace(tzinfo=None).date()}.xlsx"
        path = self.export_dir / filename
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Rozetka"
        sheet.append(self.columns)
        for product in products:
            sheet.append([
                product.get("sku", ""),
                product.get("name", ""),
                product.get("brand", ""),
                product.get("price", ""),
                product.get("stock", ""),
                product.get("height_cm", ""),
                product.get("width_cm", ""),
                product.get("length_cm", ""),
                product.get("weight_kg", ""),
                product.get("category", ""),
                product.get("description", ""),
                product.get("image_url", ""),
            ])
        workbook.save(path)
        return path
