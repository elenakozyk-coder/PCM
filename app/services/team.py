"""Seat admission and invitation acceptance serialize on the workspace row."""
from datetime import UTC, datetime

from sqlalchemy import func, select

from app.models.enterprise import SeatRequest, TeamInvitation
from app.models.saas import Membership, Workspace
from app.services.plans import PLANS, ROLE_MIGRATION, ROLES, normalize_role
from app.services.product_lifecycle import record_audit
from app.services.saas_core import lock_workspace
from app.services.security import fail


def pending_invitations(workspace_id):
    return (TeamInvitation.workspace_id == workspace_id, TeamInvitation.accepted_at.is_(None),
            TeamInvitation.revoked_at.is_(None), TeamInvitation.expires_at > datetime.now(UTC).replace(tzinfo=None))


def seat_limits(workspace, plan=None):
    definition = PLANS.get(plan or workspace.plan, PLANS["START"])
    manager_limit = definition["managers"] + (workspace.extra_manager_seats or 0)
    worker_limit = definition["workers"] + (workspace.extra_worker_seats or 0)
    if "users_limit" in definition:
        manager_limit = worker_limit = definition["users_limit"] - 1 + (workspace.extra_manager_seats or 0) + (workspace.extra_worker_seats or 0)
    return {
        "owner": 1,
        "admin": manager_limit,
        "manager": manager_limit,
        "content_editor": manager_limit,
        "packer": worker_limit,
        "worker": worker_limit,
        "viewer": worker_limit,
    }


def seat_usage(db, workspace_id):
    used = dict.fromkeys(ROLES, 0)
    for role, count in db.execute(select(Membership.role, func.count()).where(Membership.workspace_id == workspace_id).group_by(Membership.role)):
        role = normalize_role(role)
        if role in used:
            used[role] += count
    pending = dict.fromkeys(ROLES, 0)
    for role, count in db.execute(select(TeamInvitation.role, func.count()).where(*pending_invitations(workspace_id)).group_by(TeamInvitation.role)):
        role = normalize_role(role)
        if role in pending:
            pending[role] += count
    return used, pending


def ensure_seat(db, workspace, role):
    role = normalize_role(role)
    if role not in ROLES:
        fail(422, "Невідома роль учасника")
    from app.config import settings
    if settings.billing_enabled:
        from app.services.billing import has_paid_access, reconcile
        if not has_paid_access(db, workspace.id): fail(402, "Спочатку поновіть основний тариф")
        reconcile(db, workspace)
    used, pending = seat_usage(db, workspace.id)
    definition = PLANS[workspace.plan]
    maximum = definition.get("users_limit")
    if maximum is not None and sum(used.values()) + sum(pending.values()) > maximum + (workspace.extra_manager_seats or 0) + (workspace.extra_worker_seats or 0):
        fail(409, "Ліміт учасників тарифу вичерпано")
    if used[role] + pending.get(role, 0) >= seat_limits(workspace)[role]:
        fail(409, f"Ліміт місць {role} вичерпано. Скасуйте зайве запрошення або змініть тариф")


def ensure_plan_seats(db, workspace, plan):
    used, pending = seat_usage(db, workspace.id)
    worker_count = used["packer"] + used["worker"] + used["viewer"] + pending["packer"] + pending["worker"] + pending["viewer"]
    if plan == "LITE" and worker_count >= 4:
        fail(409, "Тариф: ліміт учасників worker вичерпано")
    limits = seat_limits(workspace, plan)
    maximum = PLANS[plan].get("users_limit")
    if maximum is not None and sum(used.values()) + sum(pending.values()) > maximum + (workspace.extra_manager_seats or 0) + (workspace.extra_worker_seats or 0):
        fail(409, "Тариф не підтримує поточну кількість учасників і запрошень")
    for role in ("admin", "manager", "content_editor", "packer", "viewer"):
        if used[role] + pending.get(role, 0) > limits[role]:
            fail(409, f"Тариф {plan}: ліміт учасників {role} — {limits[role]}, включно з активними запрошеннями")


def fulfill_seat_request(db, request_id, verified_payment_reference):
    """Internal boundary for Phase 5's verified payment handler; no public grant API."""
    if not isinstance(verified_payment_reference, str) or not 1 <= len(verified_payment_reference) <= 200:
        raise ValueError("A verified payment reference is required")
    order = db.get(SeatRequest, request_id)
    if not order:
        fail(404, "Заявку не знайдено")
    workspace = db.get(Workspace, order.workspace_id)
    lock_workspace(db, workspace)
    db.refresh(order)
    if order.status == "fulfilled":
        if order.payment_reference != verified_payment_reference:
            fail(409, "Заявку вже активовано іншим платежем")
        return order
    if order.status != "pending" or db.scalar(select(SeatRequest.id).where(SeatRequest.payment_reference == verified_payment_reference)):
        fail(409, "Платіж уже використано або заявку скасовано")
    # Map old role names to new ones
    role = ROLE_MIGRATION.get(order.role, order.role)
    field = "extra_manager_seats" if role in ("admin", "manager", "content_editor") else "extra_worker_seats"
    previous = getattr(workspace, field)
    setattr(workspace, field, previous + order.quantity)
    order.status, order.payment_reference, order.fulfilled_at = "fulfilled", verified_payment_reference, datetime.now(UTC).replace(tzinfo=None)
    record_audit(db, workspace.id, "seats", order.id, "seats_activated", {field: {"before": previous, "after": previous + order.quantity}})
    db.flush()
    return order
