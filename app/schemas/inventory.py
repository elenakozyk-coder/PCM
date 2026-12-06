"""Bounded, strict inputs; tenant and actor identities always come from auth."""
from typing import Annotated

from pydantic import Field, field_validator

from app.schemas.saas import Input

Identifier = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Quantity = Annotated[int, Field(strict=True, ge=1, le=1_000_000_000)]


class WarehouseCreate(Input):
    name: str = Field(min_length=1, max_length=100)
    location: str = Field(default="", max_length=255)


class WarehouseState(Input):
    is_active: bool = Field(strict=True)


class FamilyCreate(Input):
    base_name: str = Field(min_length=1, max_length=255)
    brand: str = Field(default="", max_length=100)
    description: str = Field(default="", max_length=4000)


class VariantCreate(Input):
    card_id: Identifier
    color: str = Field(default="", max_length=50)
    size: str = Field(default="", max_length=50)


class StockAdjustment(Input):
    variant_id: Identifier
    warehouse_id: Identifier
    quantity_delta: int = Field(strict=True, ge=-1_000_000_000, le=1_000_000_000)
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[A-Za-z0-9_.:-]+$")
    notes: str = Field(min_length=1, max_length=1000)

    @field_validator("quantity_delta")
    @classmethod
    def nonzero(cls, value):
        if value == 0:
            raise ValueError("Adjustment must be nonzero")
        return value


class ReservationCreate(Input):
    variant_id: Identifier
    warehouse_id: Identifier
    source: str = Field(default="manual", min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_-]*$")
    order_id: str = Field(min_length=1, max_length=100)
    order_line_id: str = Field(default="", max_length=100)
    quantity: Quantity
    hold_seconds: int = Field(default=86400, strict=True, ge=60, le=604800)
