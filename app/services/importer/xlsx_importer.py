from __future__ import annotations

import csv
from io import BytesIO, StringIO
from pathlib import Path
from typing import Any, BinaryIO

from openpyxl import load_workbook

HEADER_ALIASES = {
    "sku": "sku",
    "артикул": "sku",
    "код товару": "sku",
    "offer id": "offer_id",
    "offer_id": "offer_id",
    "offerid": "offer_id",
    "ідентифікатор пропозиції": "offer_id",
    "ean": "ean",
    "штрихкод": "ean",
    "штрих код": "ean",
    "штрих-код": "ean",
    "бренд": "brand",
    "brand": "brand",
    "назва": "name",
    "name": "name",
    "наименование": "name",
    "опис": "description",
    "description": "description",
    "категорія": "category",
    "категория": "category",
    "category": "category",
    "ціна": "price",
    "цена": "price",
    "price": "price",
    "залишок": "stock",
    "кількість": "stock",
    "количество": "stock",
    "stock": "stock",
    "висота шт., см": "height_cm",
    "висота шт. см": "height_cm",
    "высота шт., см": "height_cm",
    "высота шт. см": "height_cm",
    "height cm": "height_cm",
    "height_cm": "height_cm",
    "ширина шт., см": "width_cm",
    "ширина шт. см": "width_cm",
    "width cm": "width_cm",
    "width_cm": "width_cm",
    "довжина шт., см": "length_cm",
    "довжина шт. см": "length_cm",
    "длина шт., см": "length_cm",
    "длина шт. см": "length_cm",
    "length cm": "length_cm",
    "length_cm": "length_cm",
    "вага шт. кг.": "weight_kg",
    "вага шт., кг.": "weight_kg",
    "вес шт. кг.": "weight_kg",
    "вес шт., кг.": "weight_kg",
    "weight kg": "weight_kg",
    "weight_kg": "weight_kg",
    "supplier url": "supplier_url",
    "supplier_url": "supplier_url",
    "посилання постачальника": "supplier_url",
    "фото": "image_url",
    "зображення": "image_url",
    "image_url": "image_url",
}


class XlsxImporter:
    def _normalize_records(self, rows: list[tuple[Any, ...]]) -> list[dict[str, Any]]:
        if not rows:
            return []

        headers = []
        for value in rows[0]:
            header = str(value or "").strip().casefold()
            headers.append(HEADER_ALIASES.get(header, header))

        records = []
        for row in rows[1:]:
            record = {
                header: row[index] if index < len(row) and row[index] is not None else ""
                for index, header in enumerate(headers)
                if header
            }
            if any(str(value).strip() for value in record.values()):
                records.append(record)
        return records

    def _parse_csv_rows(self, raw: bytes | str) -> list[dict[str, Any]]:
        text = raw.decode("utf-8-sig", errors="replace") if isinstance(raw, (bytes, bytearray)) else raw
        if not text.strip():
            return []

        buffer = StringIO(text, newline="")
        return self._normalize_records(list(csv.reader(buffer)))

    def import_file(self, file_path: str | Path | BinaryIO) -> list[dict[str, Any]]:
        """Import records from a file path or a file-like object (UploadFile.file).

        Supports: .xlsx, .xls, .csv. If a file-like object is provided, the importer
        will attempt to open it as XLSX first, then fall back to CSV parsing.
        """
        if hasattr(file_path, "read"):
            raw = file_path.read()
            if isinstance(raw, (bytes, bytearray)):
                bio = BytesIO(raw)
                try:
                    workbook = load_workbook(bio, read_only=True, data_only=True)
                    sheet = workbook.active
                    rows = list(sheet.iter_rows(values_only=True))
                    return self._normalize_records(rows)
                except Exception:
                    try:
                        return self._parse_csv_rows(raw)
                    except Exception as exc:
                        raise ValueError(f"Unable to parse uploaded file: {exc}") from exc

            if isinstance(raw, str):
                try:
                    return self._parse_csv_rows(raw)
                except Exception as exc:
                    raise ValueError(f"Unable to parse uploaded file: {exc}") from exc

        path = Path(file_path)
        ext = path.suffix.lower()

        if ext in {".xlsx", ".xls"}:
            workbook = load_workbook(path, read_only=True, data_only=True)
            sheet = workbook.active
            rows = list(sheet.iter_rows(values_only=True))
            return self._normalize_records(rows)

        if ext == ".csv":
            with path.open("r", encoding="utf-8-sig", newline="") as file:
                return self._normalize_records(list(csv.reader(file)))

        if ext in {".xml", ".yml"}:
            raise ValueError(f"Unsupported import format for now: {ext}")

        raise ValueError(f"Unsupported file type: {ext}")
