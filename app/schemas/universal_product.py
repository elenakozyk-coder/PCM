from __future__ import annotations

from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator


class UniversalProduct(BaseModel):
    """Destination-neutral data; unknown commercial values stay null."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=1, max_length=4000)
    category: str = Field(min_length=1, max_length=150)
    price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    sku: str | None = Field(default=None, min_length=1, max_length=100)
    attributes: dict[str, str] = Field(default_factory=dict, max_length=100)
    image_urls: list[HttpUrl] = Field(default_factory=list, max_length=20)

    @field_validator("attributes")
    @classmethod
    def bounded_attributes(cls, attributes: dict[str, str]) -> dict[str, str]:
        if any(not key.strip() or len(key) > 100 or len(value) > 2000 for key, value in attributes.items()):
            raise ValueError("Invalid attribute name or value")
        return attributes

    @model_validator(mode="after")
    def currency_required(self):
        if self.price is not None and self.currency is None:
            raise ValueError("Currency is required when price is known")
        return self


def from_generated_product(product, *, image_urls: list[str] | None = None) -> UniversalProduct:
    """Bridge the existing vision result. Never infer prices from a photograph."""
    return UniversalProduct(
        title=product.title, description=product.description,
        category=product.category_suggestion, attributes=product.attributes.model_dump(),
        image_urls=image_urls or [],
    )
