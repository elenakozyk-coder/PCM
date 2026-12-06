from typing import Literal

from pydantic import BaseModel, ConfigDict

PlanName = Literal["START", "GROWTH", "SCALE", "LITE", "STANDARD", "PRO"]


class SubscriptionChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan: PlanName
    mcp_enabled: bool = False
    # Optional for existing API clients; the new UI sends both to prevent stale changes.
    expected_plan: PlanName | None = None
    expected_mcp_enabled: bool | None = None


class SubscriptionRead(BaseModel):
    plan: PlanName
    mcp_enabled: bool
    used: int
    sku_limit: int
    sku_unlimited: bool = False
    users_limit: int = 0
    sku_remaining: int
    utilization_percent: float
    managers_used: int
    managers_limit: int
    workers_used: int
    workers_limit: int
    managers_pending: int
    workers_pending: int
    extra_manager_seats: int
    extra_worker_seats: int
    monthly_price: int
    currency: Literal["EUR"] = "EUR"
    billing_interval: Literal["month"] = "month"
    billing_mode: Literal["beta", "monobank"] = "beta"
    payment_connected: bool = False
    paid_access: bool = True
    can_manage: bool
    readonly_reason: str | None = None


class SubscriptionHistoryItem(BaseModel):
    id: str
    created_at: str
    actor_id: str
    previous_plan: PlanName
    plan: PlanName
    previous_mcp_enabled: bool
    mcp_enabled: bool
    message: str
