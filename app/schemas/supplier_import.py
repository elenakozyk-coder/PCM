from typing import Literal
import re

from pydantic import Field, field_validator

from app.schemas.saas import Input

ImportField = Literal["sku", "title", "description", "price", "currency", "barcode", "category", "image_urls", "height_cm", "width_cm", "length_cm", "weight_kg", "notes", "brand", "color", "material", "style"]
ImportMode = Literal["create_only", "update_only", "upsert"]


class ImportPreviewInput(Input):
    mapping: dict[str, str] = Field(min_length=1, max_length=540)
    mode: ImportMode = "create_only"
    currency: str = Field(default="UAH", pattern=r"^[A-Z]{3}$")

    @field_validator("mapping")
    @classmethod
    def valid_mapping(cls, mapping):
        from app.services.supplier_mapping import FIELDS
        for key, column in mapping.items():
            if key not in FIELDS and not (key.startswith("attribute:") and 0 < len(key[10:]) <= 100 and all(ord(c) >= 32 for c in key)):
                raise ValueError("Невідоме поле зіставлення")
            if not re.fullmatch(r"c\d{1,3}", column):
                raise ValueError("Некоректна колонка")
        return mapping


class SheetsImportInput(Input):
    header_row: int = Field(default=1, ge=1, le=50)


class JsonImportInput(Input):
    products: list[dict] = Field(min_length=1, max_length=500)
    supplier_name: str = Field(default="Універсальний JSON", min_length=2, max_length=120)


class ImportStartInput(Input):
    revision: int = Field(ge=1)
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    skip_invalid: bool = True
