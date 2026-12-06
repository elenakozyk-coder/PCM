from __future__ import annotations

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.config import settings
from app.models.saas import Membership, SyncLog, User, Workspace
from app.schemas.subscription import SubscriptionChange, SubscriptionRead
from app.services.plans import PLANS
from app.services.security import fail, require_account, require_owner
from app.services.team import ensure_plan_seats, seat_limits, seat_usage
from app.services.saas_core import lock_workspace


def ensure_workspace_subscription(db: Session, workspace_id: str | int):
    """Create the initial subscription once, serialized with workspace mutations."""
    from app.models.billing import WorkspaceSubscription
    identifier = str(workspace_id)
    row = db.get(WorkspaceSubscription, identifier)
    if row is not None:
        return row
    workspace = db.get(Workspace, identifier)
    if workspace is None:
        fail(404, "Робочий простір не знайдено")
    lock_workspace(db, workspace, allow_locked=True)
    row = db.get(WorkspaceSubscription, identifier)
    if row is None:
        row = WorkspaceSubscription(workspace_id=identifier, plan="START", price_eur=0,
                                    status="active", billing_cycle="monthly")
        db.add(row)
    db.commit()
    db.refresh(row)
    return row


def summary(db: Session, workspace: Workspace, user: User) -> SubscriptionRead:
    from app.services.monobank_gateway import ready
    from app.services.billing import has_paid_access, workspace_addons
    ensure_workspace_subscription(db, workspace.id)
    definition = PLANS.get(workspace.plan, PLANS["START"])
    limit = settings.guest_sku_limit if user.is_guest else definition["sku_limit"]
    used, pending = seat_usage(db, workspace.id)
    limits = seat_limits(workspace)
    reason = (
        "Зміна тарифу доступна після реєстрації" if user.is_guest else
        "Тарифом керує власник робочого простору" if workspace.owner_id != user.id else
        "Спочатку ознайомтеся з бібліотекою знань" if not user.onboarded else None
    )
    return SubscriptionRead(
        plan=workspace.plan if workspace.plan in PLANS else "START", mcp_enabled=bool(workspace.mcp_enabled),
        sku_unlimited=bool(definition.get("sku_unlimited", False)),
        users_limit=definition.get("users_limit", 1 + definition["managers"] + definition["workers"]) + (workspace.extra_manager_seats or 0) + (workspace.extra_worker_seats or 0),
        used=workspace.product_count, sku_limit=limit,
        sku_remaining=max(0, limit - workspace.product_count),
        utilization_percent=round(workspace.product_count / limit * 100, 1) if limit else 100,
        managers_used=used["admin"] + used["manager"] + used["content_editor"], managers_limit=limits["admin"],
        workers_used=used["packer"] + used["viewer"], workers_limit=limits["packer"],
        managers_pending=pending["admin"] + pending["manager"] + pending["content_editor"], workers_pending=pending["packer"] + pending["viewer"],
        extra_manager_seats=workspace.extra_manager_seats or 0, extra_worker_seats=workspace.extra_worker_seats or 0,
        monthly_price=definition["price"] + sum(item["price_eur"] for item in workspace_addons(db, workspace.id) if item["enabled"]), can_manage=reason is None, readonly_reason=reason,
        billing_mode="monobank" if settings.billing_enabled else "beta", payment_connected=ready(),
        paid_access=user.is_guest or has_paid_access(db, workspace.id),
    )


def change_subscription(db: Session, workspace: Workspace, user: User, payload: SubscriptionChange) -> SubscriptionRead:
    require_account(user)
    require_owner(db, workspace, user)
    if settings.billing_enabled or settings.environment != "local":
        fail(409, "У платіжному режимі тариф активується лише після перевіреної оплати через Checkout")
    # The same workspace row is locked by SKU creation, serializing a downgrade with uploads.
    lock_workspace(db, workspace)
    if (
        payload.expected_plan is not None and payload.expected_plan != workspace.plan
    ) or (
        payload.expected_mcp_enabled is not None and payload.expected_mcp_enabled != workspace.mcp_enabled
    ):
        db.rollback()
        fail(409, "Підписку вже змінено в іншій вкладці. Оновіть сторінку тарифів")
    target = PLANS[payload.plan]
    if not target.get("sku_unlimited", False) and workspace.product_count > target["sku_limit"]:
        db.rollback()
        fail(409, f"Тариф {payload.plan} підтримує {target['sku_limit']} SKU. Зараз у просторі {workspace.product_count} SKU")
    ensure_plan_seats(db, workspace, payload.plan)
    if workspace.plan == payload.plan and workspace.mcp_enabled == payload.mcp_enabled:
        db.commit()
        return summary(db, workspace, user)
    previous_plan, previous_mcp = workspace.plan, workspace.mcp_enabled
    workspace.plan, workspace.mcp_enabled = payload.plan, payload.mcp_enabled
    message = f"Тариф {previous_plan} → {payload.plan}; AI-асистент {'увімкнено' if payload.mcp_enabled else 'вимкнено'}. Бета-режим: кошти не списано"
    db.add(SyncLog(
        workspace_id=workspace.id, destination="subscription", status="success", message=message,
        snapshot={
            "title": "Зміна підписки", "actor_id": user.id,
            "previous_plan": previous_plan, "plan": payload.plan,
            "previous_mcp_enabled": previous_mcp, "mcp_enabled": payload.mcp_enabled,
        },
    ))
    db.commit()
    return summary(db, workspace, user)


def history(db: Session, workspace_id: str) -> list[dict]:
    entries = db.scalars(select(SyncLog).where(SyncLog.workspace_id == workspace_id, SyncLog.destination == "subscription").order_by(SyncLog.created_at.desc(), SyncLog.id.desc()).limit(50))
    return [
        {"id": entry.id, "created_at": entry.created_at.isoformat() + "Z", "message": entry.message,
         **{key: entry.snapshot[key] for key in ("actor_id", "previous_plan", "plan", "previous_mcp_enabled", "mcp_enabled")}}
        for entry in entries
    ]
