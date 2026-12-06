"""Order and outbox schemas; tenant/actor identities always come from auth."""
from decimal import Decimal
from typing import Literal

from pydantic import Field

from app.schemas.saas import Input


class OrderLineIn(Input):
    variant_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    sku: str = Field(min_length=1, max_length=100)
    quantity: int = Field(strict=True, ge=1, le=1_000_000)
    unit_price: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    cost_price_snapshot: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)


class OrderCreate(Input):
    channel: Literal["prom", "rozetka", "foxtrot", "shopify", "manual"] = "manual"
    external_order_id: str = Field(min_length=1, max_length=128)
    warehouse_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    customer_name: str = Field(min_length=1, max_length=200)
    customer_phone: str = Field(min_length=1, max_length=50)
    delivery_provider: Literal["nova_poshta", "ukrposhta", "meest"] = "nova_poshta"
    ttn_number: str = Field(default="", max_length=64)
    total_amount: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    assigned_manager_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    request_key: str = Field(min_length=16, max_length=64, pattern=r"^[A-Za-z0-9_.:-]+$")
    lines: list[OrderLineIn] = Field(min_length=1, max_length=200)


class OrderLineOut(Input):
    id: str
    variant_id: str
    sku: str
    quantity: int
    unit_price: str
    cost_price_snapshot: str


class OrderLinePackerOut(Input):
    """Проекція позиції для пакувальника: без cost_price_snapshot."""
    id: str
    variant_id: str
    sku: str
    quantity: int
    unit_price: str


class OrderOut(Input):
    id: str
    internal_number: str
    status: str
    channel: str
    external_order_id: str | None
    total_amount: str
    customer_name: str
    customer_phone: str
    delivery_provider: str
    ttn_number: str
    assigned_manager_id: str | None
    created_at: str
    updated_at: str
    lines: list[OrderLineOut]


class OrderPackerOut(Input):
    """Проекція замовлення для пакувальника: без закупівої ціни, без загальної суми, без секретів."""
    id: str
    internal_number: str
    status: str
    channel: str
    external_order_id: str | None
    customer_name: str
    customer_phone: str
    delivery_provider: str
    ttn_number: str
    created_at: str
    updated_at: str
    lines: list[OrderLinePackerOut]


class OrderStatusUpdate(Input):
    status: Literal["confirmed", "packing", "shipped", "delivered", "cancelled", "returned"]
    ttn_number: str = Field(default="", max_length=64)


class OrderListItem(Input):
    id: str
    internal_number: str
    status: str
    channel: str
    external_order_id: str | None
    total_amount: str | None
    customer_name: str
    customer_phone: str
    delivery_provider: str
    ttn_number: str
    assigned_manager_id: str | None
    created_at: str


class OrderList(Input):
    items: list[OrderListItem]
    total: int


class OutboxEventOut(Input):
    id: str
    aggregate_type: str
    aggregate_id: str
    event_type: str
    status: str
    retry_count: int
    next_attempt_at: str | None
    created_at: str