"""One reservation per action; workspace row locks serialize every balance change."""
from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import select

from app.config import settings
from app.models.ai_economy import TicketPackRequest, TicketPeriod, TicketReservation, TicketWallet
from app.services.product_lifecycle import record_audit
from app.services.saas_core import lock_workspace
from app.services.security import fail, require_account, require_owner


def window(now=None):
    now = now or datetime.now(UTC).replace(tzinfo=None)
    start = datetime(now.year, now.month, 1)
    end = datetime(now.year + (now.month == 12), 1 if now.month == 12 else now.month + 1, 1)
    return start, end


def quota(workspace, user):
    return settings.ai_tickets_guest if user.is_guest else getattr(settings, "ai_tickets_" + workspace.plan.lower())


def balance(db, workspace, user):
    from app.services.monobank_gateway import ready
    start, end = window()
    period = db.scalar(select(TicketPeriod).where(TicketPeriod.workspace_id == workspace.id, TicketPeriod.starts_at == start))
    wallet = db.get(TicketWallet, workspace.id)
    limit, used, held = quota(workspace, user), period.used if period else 0, period.reserved if period else 0
    monthly = max(0, limit - used - held) if limit is not None else 0
    return {"monthly_limit": limit, "monthly_used": used, "monthly_reserved": held, "monthly_remaining": monthly,
            "pack_remaining": wallet.available if wallet else 0, "pack_reserved": wallet.reserved if wallet else 0,
            "remaining": monthly + (wallet.available if wallet else 0), "renew_at": end.isoformat() + "Z",
            "can_order": not user.is_guest and workspace.owner_id == user.id, "payment_connected": ready(), "billing_enabled": settings.billing_enabled,
            "packs": [100, 500, 1000], "policy_configured": limit is not None}


def reserve(db, workspace, user, operation_key):
    lock_workspace(db, workspace)
    previous = db.scalar(select(TicketReservation).where(TicketReservation.workspace_id == workspace.id, TicketReservation.operation_key == operation_key))
    if previous:
        return previous
    start, end = window()
    period = db.scalar(select(TicketPeriod).where(TicketPeriod.workspace_id == workspace.id, TicketPeriod.starts_at == start))
    if not period:
        period = TicketPeriod(workspace_id=workspace.id, starts_at=start, ends_at=end)
        db.add(period); db.flush()
    wallet = db.get(TicketWallet, workspace.id)
    limit = quota(workspace, user)
    if limit is not None and period.used + period.reserved < limit:
        period.reserved += 1
        source = "monthly"
    elif wallet and wallet.available > 0:
        wallet.available -= 1
        wallet.reserved += 1
        source = "pack"
    else:
        raise HTTPException(429 if limit is not None else 409, detail={"severity": "warning", "error_id": "AI_TICKETS_EXHAUSTED" if limit is not None else "AI_TICKET_POLICY_UNSET",
            "renew_at": end.isoformat() + "Z", "message": "AI-квитки вичерпано. Ручне редагування доступне безкоштовно." if limit is not None else "Ліміт AI-квитків цього тарифу ще не налаштовано. Ручне редагування доступне безкоштовно."})
    reservation = TicketReservation(workspace_id=workspace.id, user_id=user.id, period_id=period.id, operation_key=operation_key, source=source)
    db.add(reservation); db.flush()
    return reservation


def settle(db, reservation_id, *, success):
    reservation = db.get(TicketReservation, reservation_id)
    if not reservation:
        raise RuntimeError("AI ticket reservation is missing")
    from app.models.saas import Workspace
    lock_workspace(db, db.get(Workspace, reservation.workspace_id), allow_locked=True)
    db.refresh(reservation)
    if reservation.status != "held":
        return
    if reservation.source == "monthly":
        period = db.get(TicketPeriod, reservation.period_id, populate_existing=True)
        period.reserved -= 1
        period.used += int(success)
    else:
        wallet = db.get(TicketWallet, reservation.workspace_id, populate_existing=True)
        wallet.reserved -= 1
        wallet.used += int(success)
        wallet.available += int(not success)
    reservation.status = "used" if success else "refunded"
    # Workers disable autoflush. Persist before the next settlement refreshes
    # the same period/wallet, especially when cancelling a whole batch.
    db.flush()


def order_pack(db, workspace, user, quantity, request_key):
    require_account(user); require_owner(db, workspace, user)
    lock_workspace(db, workspace)
    previous = db.scalar(select(TicketPackRequest).where(TicketPackRequest.workspace_id == workspace.id, TicketPackRequest.request_key == request_key))
    if previous:
        if previous.quantity != quantity:
            fail(409, "Ключ заявки вже використано для іншого пакета")
        return previous
    order = TicketPackRequest(workspace_id=workspace.id, user_id=user.id, quantity=quantity, request_key=request_key)
    db.add(order); db.flush()
    record_audit(db, workspace.id, "tickets", order.id, "ticket_pack_requested", {"quantity": {"after": quantity}})
    return order


def fulfill_pack(db, order_id, payment_reference, *, allow_locked=False):
    """Trusted payment settlement only; there is deliberately no public grant route."""
    from app.models.saas import Workspace
    order = db.get(TicketPackRequest, order_id)
    if not order or not payment_reference or len(payment_reference) > 200:
        raise ValueError("A verified order and payment reference are required")
    lock_workspace(db, db.get(Workspace, order.workspace_id), allow_locked=allow_locked)
    db.refresh(order)
    if order.status == "fulfilled":
        if order.payment_reference != payment_reference:
            raise ValueError("Order was settled with another payment")
        return
    if db.scalar(select(TicketPackRequest.id).where(TicketPackRequest.payment_reference == payment_reference)):
        raise ValueError("Payment has already been applied")
    if order.status != "pending_checkout":
        raise ValueError("Order is not awaiting payment")
    wallet = db.get(TicketWallet, order.workspace_id)
    if not wallet:
        wallet = TicketWallet(workspace_id=order.workspace_id, available=0, reserved=0, used=0)
        db.add(wallet)
    wallet.available += order.quantity
    order.status, order.payment_reference, order.fulfilled_at = "fulfilled", payment_reference, datetime.now(UTC).replace(tzinfo=None)
    record_audit(db, order.workspace_id, "tickets", order.id, "ticket_pack_fulfilled", {"quantity": {"after": order.quantity}})
