from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ProductBase(BaseModel):
    sku: str | None = None
    offer_id: str | None = None
    ean: str | None = None
    brand: str | None = None
    name: str | None = None
    description: str | None = None
    category: str | None = None
    price: float | None = None
    stock: int | None = None
    height_cm: float | None = None
    width_cm: float | None = None
    length_cm: float | None = None
    weight_kg: float | None = None
    supplier_url: str | None = None
    image_url: str | None = None
    status: str = "IMPORTED"


class ProductCreate(ProductBase):
    pass


class ProductRead(ProductBase):
    id: int

    model_config = ConfigDict(from_attributes=True)


class ProductAttributeRead(BaseModel):
    id: int | None = None
    name: str
    original_value: str | None = None
    ai_value: str | None = None
    approved_value: str | None = None
    source_url: str | None = None
    source_type: str | None = None
    confidence: float = 0.0
    status: str = "pending"

    model_config = ConfigDict(from_attributes=True)


class AISuggestionRead(BaseModel):
    id: int
    provider: str | None = None
    suggestion: dict | None = None
    confidence_overall: float | None = None

    model_config = ConfigDict(from_attributes=True)


class ProductDetail(ProductRead):
    attributes: list[ProductAttributeRead] = Field(default_factory=list)
    ai_suggestions: list[AISuggestionRead] = Field(default_factory=list)
