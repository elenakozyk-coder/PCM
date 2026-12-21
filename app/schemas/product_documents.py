"""Dynamic JSON values with explicit resource bounds instead of fixed attributes."""
import json
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StrictBool, field_validator


class Translation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(default="", max_length=60)
    description: str = Field(default="", max_length=20000)

    @field_validator("title")
    @classmethod
    def clean(cls, value):
        # Titles remain plain text; descriptions use the HTML sanitizer below.
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", value)

    @field_validator("description")
    @classmethod
    def rich_description(cls, value):
        from app.services.rich_text import sanitize_html
        return sanitize_html(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", value))


def bounded_document(value):
    encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
    if len(encoded.encode("utf-8")) > 256 * 1024:
        raise ValueError("JSON-документ перевищує 256 КіБ")
    nodes = 0
    def visit(item, depth=0):
        nonlocal nodes
        nodes += 1
        if depth > 8 or nodes > 10000:
            raise ValueError("JSON-документ надто глибокий або великий")
        if isinstance(item, dict):
            for key, child in item.items():
                if not key or len(key) > 100 or any(ord(char) < 32 for char in key):
                    raise ValueError("Некоректна назва атрибута")
                visit(child, depth + 1)
        elif isinstance(item, list):
            for child in item:
                visit(child, depth + 1)
        elif isinstance(item, str) and (len(item) > 10000 or any(ord(char) < 32 and char not in "\t\r\n" for char in item)):
            raise ValueError("Некоректний текст атрибута")
    visit(value)
    return value


SearchTag = Annotated[str, Field(min_length=1, max_length=100)]


class ImageMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    altText: str = Field(default="", max_length=160)
    tags: list[SearchTag] = Field(default_factory=list, max_length=15)


class ListingOverride(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    customTitle: str | None = Field(default=None, max_length=200)
    customDescription: str | None = Field(default=None, max_length=10000)
    searchKeywords: list[SearchTag] = Field(default_factory=list, max_length=30)
    bulletHighlights: list[Annotated[str, Field(min_length=1, max_length=220)]] = Field(default_factory=list, max_length=8)
    suggestedCategoryPath: str | None = Field(default=None, max_length=300)
    customPrice: float | None = Field(default=None, ge=0, le=999999999999.99)
    categoryCode: str | None = Field(default=None, max_length=100)


class ProductDocuments(BaseModel):
    attributes: dict[str, JsonValue] = Field(default_factory=dict, max_length=5000)
    translations: dict[str, Translation] = Field(default_factory=dict, max_length=16)
    seo_tags: list[str] = Field(default_factory=list, max_length=100)
    marketplaces: dict[str, StrictBool] = Field(default_factory=dict, max_length=50)
    marketplace_overrides: dict[Literal["rozetka", "prom", "monomarket"], ListingOverride] = Field(default_factory=dict)
    short_summary: str = Field(default="", max_length=500)
    image_metadata: dict[Annotated[str, Field(min_length=1, max_length=2048)], ImageMetadata] = Field(default_factory=dict, max_length=21)

    @field_validator("attributes")
    @classmethod
    def attributes_bound(cls, value):
        return bounded_document(value)

    @field_validator("translations")
    @classmethod
    def languages(cls, value):
        if any(not re.fullmatch(r"[a-z]{2,3}(?:-[A-Z]{2})?", locale) for locale in value):
            raise ValueError("Код мови: uk, ru, en або en-US")
        return value

    @field_validator("seo_tags")
    @classmethod
    def tags(cls, values):
        tags = list(dict.fromkeys(value.strip() for value in values))
        if any(not value or len(value) > 100 or any(ord(char) < 32 for char in value) for value in tags):
            raise ValueError("SEO-тег має містити від 1 до 100 символів")
        return tags

    @field_validator("marketplaces")
    @classmethod
    def platform_names(cls, value):
        if any(not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", key) for key in value):
            raise ValueError("Некоректний код маркетплейсу")
        return value
