from __future__ import annotations

import re
from pydantic import BaseModel, ConfigDict, Field, field_validator

class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class GeneratedAttributes(StrictModel):
    color: str = Field(min_length=1, max_length=100)
    material: str = Field(min_length=1, max_length=150)
    style: str = Field(min_length=1, max_length=100)


class GeneratedProduct(StrictModel):
    title: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=1, max_length=4000)
    category_suggestion: str = Field(min_length=1, max_length=150)
    attributes: GeneratedAttributes

    @field_validator("description")
    @classmethod
    def validate_paragraphs(cls, value: str) -> str:
        paragraphs = re.split(r"\n\s*\n", value.strip())
        if len(paragraphs) not in (2, 3) or any(not p.strip() for p in paragraphs):
            raise ValueError("Description must contain two or three paragraphs")
        return "\n\n".join(p.strip() for p in paragraphs)


class ProductDraftMapping(StrictModel):
    sku: str = Field(min_length=1, max_length=100)
    product: GeneratedProduct
    image_urls: list[str] = Field(default_factory=list, max_length=20)
