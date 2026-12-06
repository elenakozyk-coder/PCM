from decimal import Decimal
import re
from typing import Literal

from pydantic import Field, field_validator, model_validator

from app.schemas.saas import Input


def clean(value: str) -> str:
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]", "", value).strip()


class ObservedAttributes(Input):
    color: str = Field(default="Не визначено", min_length=1, max_length=150)
    material: str = Field(default="Не визначено", min_length=1, max_length=150)
    style: str = Field(default="Не визначено", min_length=1, max_length=150)

    @field_validator("color", "material", "style", mode="before")
    @classmethod
    def clean_values(cls, value):
        return clean(value) if isinstance(value, str) else value

    @field_validator("material")
    @classmethod
    def qualify_material(cls, value):
        if value.casefold() in {"невідомо", "не визначено", "не видно"}:
            return "Не визначено"
        if not value.casefold().startswith(("ймовір", "імовір")):
            return "Ймовірно: " + value
        return value


class GeneratedCard(Input):
    # The model cannot provide IDs, barcode, physical measurements or image URLs.
    title: str = Field(default="", max_length=60)
    description: str = Field(default="", max_length=4000)
    category: str = Field(default="", max_length=150)
    price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    attributes: ObservedAttributes = Field(default_factory=ObservedAttributes)
    notes: str = Field(default="", max_length=1000)

    @field_validator("title", "description", "category", "notes", mode="before")
    @classmethod
    def clean_strings(cls, value):
        return clean(value) if isinstance(value, str) else value

    @field_validator("description")
    @classmethod
    def paragraphs(cls, value):
        if not value:
            return value
        parts = [part.strip() for part in re.split(r"\n\s*\n", value) if part.strip()]
        if not 2 <= len(parts) <= 3:
            raise ValueError("Опис має містити 2–3 абзаци")
        return "\n\n".join(parts)


class DomainDecision(Input):
    allowed: bool = Field(strict=True)
    reason: Literal["product", "navigation", "out_of_domain", "override_attempt", "unclear"]

    @model_validator(mode="after")
    def consistent(self):
        if self.allowed != (self.reason in {"product", "navigation"}):
            raise ValueError("Суперечлива класифікація запиту")
        return self


class GenerationResult(Input):
    outcome: Literal["product", "out_of_domain", "unrecognized_product"]
    product: GeneratedCard | None

    @model_validator(mode="after")
    def consistent(self):
        if (self.outcome == "product") != (self.product is not None):
            raise ValueError("Картка не відповідає результату розпізнавання")
        return self


class CannotGenerate(Input):
    reason: Literal["out_of_domain", "unrecognized_product", "insufficient_information"]


class GenerationCapabilities(Input):
    provider: str = "Anthropic"
    model: str
    configured: bool
    ready: bool
    reason: Literal["missing_key", "retired_model", "workers_disabled", "provider_unavailable"] | None = None
    message: str
    max_images: int
    price_currency: str = "UAH"
