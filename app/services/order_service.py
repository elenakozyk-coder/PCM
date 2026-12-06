"""Order core business logic: idempotent ingestion, state machine, packer projection.

All mutations run in a single transaction with pessimistic stock locking
(InventoryService.reserve_stock_atomic / transition) and append-only audit + outbox.
"""
from datetime import UTC, datetime
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import func, select

from app.models.inventory import StockLedger


class _ReservationReq(BaseModel):
    source: str
    order_id: str
    order_line_id: str
    warehouse_id: str
    variant_id: str
    quantity: int
    hold_seconds: int


from app.models.orders import (
    Order,
    OrderChannel,
    OrderLine,
    OrderStatus,
    OutboxEvent,
    OutboxStatus,
    ExternalOrderLink,
)
from app.models.saas import User, Workspace
from app.services.inventory import InventoryService
from app.services.product_lifecycle import audit_context, record_audit
from app.services.rbac import require_permission
from app.services.saas_core import lock_workspace
from app.services.security import fail

# Valid order status transitions: (from_status, set of allowed to_statuses)
_TRANSITIONS = {
    OrderStatus.NEW: {OrderStatus.CONFIRMED, OrderStatus.CANCELLED},
    OrderStatus.CONFIRMED: {OrderStatus.PACKING, OrderStatus.CANCELLED},
    OrderStatus.PACKING: {OrderStatus.SHIPPED, OrderStatus.CANCELLED},
    OrderStatus.SHIPPED: {OrderStatus.DELIVERED, OrderStatus.RETURNED, OrderStatus.CANCELLED},
    OrderStatus.DELIVERED: set(),
    OrderStatus.CANCELLED: set(),
    OrderStatus.RETURNED: set(),
}

# Terminal statuses that release or consume stock reservations.
_RELEASE_STATUSES = {OrderStatus.CANCELLED, OrderStatus.RETURNED}
_CONSUME_STATUSES = {OrderStatus.SHIPPED}


class OrderService:
    def __init__(self, db, workspace: Workspace, user=None, *, source="orders"):
        self.db, self.workspace, self.user = db, workspace, user
        audit_context(db, user, source=source)

    def begin(self, permission="orders:manage"):
        lock_workspace(self.db, self.workspace)
        if self.user is not None:
            require_permission(self.db, self.workspace, self.user, permission)

    def _next_internal_number(self) -> str:
        result = self.db.scalar(
            select(func.coalesce(func.max(Order.internal_number), "ORD-000000")).where(
                Order.workspace_id == self.workspace.id
            )
        )
        digits = "".join(ch for ch in str(result) if ch.isdigit()) or "0"
        return f"ORD-{int(digits) + 1:06d}"

    def ingest_external_order(self, payload, user=None) -> Order:
        """Idempotent order ingestion: order + lines + stock reservation + outbox event in one transaction."""
        self.begin("orders:manage")
        self.user = user or self.user

        # Idempotency 1: same marketplace order already ingested?
        existing_link = self.db.scalar(
            select(ExternalOrderLink).where(
                ExternalOrderLink.workspace_id == self.workspace.id,
                ExternalOrderLink.channel == payload.channel,
                ExternalOrderLink.external_order_id == payload.external_order_id,
            )
        )
        if existing_link:
            return self.db.get(Order, existing_link.order_id)

        # Idempotency 2: same request_key already processed (retry of identical webhook)?
        existing_ledger = self.db.scalar(
            select(StockLedger).where(
                StockLedger.workspace_id == self.workspace.id,
                StockLedger.operation_key == "order:" + payload.request_key,
            )
        )
        if existing_ledger:
            fail(409, "Операцію вже оброблено")

        total_amount = payload.total_amount or sum(
            ((line.unit_price or Decimal("0")) * line.quantity for line in payload.lines),
            Decimal("0"),
        )

        order = Order(
            workspace_id=self.workspace.id,
            internal_number=self._next_internal_number(),
            status=OrderStatus.NEW,
            channel=payload.channel,
            external_order_id=payload.external_order_id,
            warehouse_id=payload.warehouse_id,
            total_amount=total_amount,
            customer_name=payload.customer_name,
            customer_phone=payload.customer_phone,
            delivery_provider=payload.delivery_provider,
            ttn_number=payload.ttn_number,
            assigned_manager_id=payload.assigned_manager_id,
        )
        self.db.add(order)
        self.db.flush()

        for line in payload.lines:
            order_line = OrderLine(
                workspace_id=self.workspace.id,
                order_id=order.id,
                variant_id=line.variant_id,
                sku=line.sku,
                quantity=line.quantity,
                unit_price=line.unit_price or Decimal("0"),
                cost_price_snapshot=line.cost_price_snapshot or Decimal("0"),
            )
            self.db.add(order_line)
            self.db.flush()

            # Atomic stock reservation with pessimistic lock (with_for_update inside InventoryService)
            InventoryService(self.db, self.workspace, self.user).reserve_stock_atomic(
                _ReservationReq(
                    source=payload.channel,
                    order_id=order.id,
                    order_line_id=order_line.id,
                    warehouse_id=payload.warehouse_id,
                    variant_id=line.variant_id,
                    quantity=line.quantity,
                    hold_seconds=86400,
                )
            )

        # Idempotency ledger entry for the whole order operation
        from app.services.inventory import fingerprint

        ledger_digest = fingerprint({"request_key": payload.request_key, "order_id": order.id})
        first_variant_id = payload.lines[0].variant_id if payload.lines else ""
        self.db.add(
            StockLedger(
                workspace_id=self.workspace.id,
                warehouse_id=payload.warehouse_id,
                variant_id=first_variant_id,
                reservation_id=None,
                change_type="import",
                operation_key="order:" + payload.request_key,
                fingerprint=ledger_digest,
                available_delta=0,
                reserved_delta=0,
                available_after=0,
                reserved_after=0,
                actor_id=self.user.id if self.user else None,
                notes="Order ingest: " + payload.external_order_id,
            )
        )

        # External order link (idempotency anchor for webhooks)
        self.db.add(
            ExternalOrderLink(
                workspace_id=self.workspace.id,
                channel=payload.channel,
                external_order_id=payload.external_order_id,
                order_id=order.id,
            )
        )

        # Outbox event: stock changed on other marketplaces must be synced
        self._enqueue_outbox(
            aggregate_type="order",
            aggregate_id=order.id,
            event_type="stock.changed",
            payload={
                "order_id": order.id,
                "internal_number": order.internal_number,
                "warehouse_id": payload.warehouse_id,
                "lines": [
                    {
                        "variant_id": line.variant_id,
                        "quantity": line.quantity,
                    }
                    for line in payload.lines
                ],
            },
        )

        record_audit(
            self.db,
            self.workspace.id,
            "order",
            order.id,
            "create",
            {
                "internal_number": order.internal_number,
                "channel": order.channel,
                "total_amount": str(total_amount),
            },
        )

        return order

    def transition_status(
        self, order_id: str, new_status: str, *, user=None, ttn_number: str = ""
    ) -> Order:
        """Order state machine with stock release/consume and outbox event."""
        self.begin("orders:manage")
        self.user = user or self.user

        order = self.db.get(Order, order_id)
        if not order or order.workspace_id != self.workspace.id:
            fail(404, "Замовлення не знайдено")

        current = OrderStatus(order.status)
        target = OrderStatus(new_status)
        if target not in _TRANSITIONS.get(current, set()):
            fail(409, f"Недійсний переход статусу: {current.value} → {target.value}")

        if target == OrderStatus.SHIPPED and not ttn_number:
            fail(409, "При відправці обов'язково вкажіть номер ТТН")

        # Stock side effects
        if target in _RELEASE_STATUSES and current == OrderStatus.PACKING:
            self._release_stock_reservations(order.id)
        elif target in _CONSUME_STATUSES and current == OrderStatus.PACKING:
            self._consume_stock_reservations(order.id)

        old_status = order.status
        order.status = target.value
        order.updated_at = datetime.now(UTC).replace(tzinfo=None)
        if ttn_number:
            order.ttn_number = ttn_number
        self.db.add(order)

        self._enqueue_outbox(
            aggregate_type="order",
            aggregate_id=order.id,
            event_type="order.status_updated",
            payload={
                "order_id": order.id,
                "internal_number": order.internal_number,
                "status_before": old_status,
                "status_after": target.value,
                "ttn_number": ttn_number,
            },
        )

        record_audit(
            self.db,
            self.workspace.id,
            "order",
            order.id,
            "status_change",
            {
                "status_before": old_status,
                "status_after": target.value,
                "ttn_number": ttn_number,
            },
        )

        return order

    def list_orders(self, user: User, status: str | None = None, q: str | None = None, offset: int = 0, limit: int = 50):
        """List orders with RBAC filtering: manager sees only own/unassigned orders."""
        from app.models.saas import Membership

        query = select(Order).where(Order.workspace_id == self.workspace.id)
        role = self._user_role(user)

        if role in ("admin", "manager", "content_editor"):
            query = query.where(
                (Order.assigned_manager_id == user.id) | (Order.assigned_manager_id.is_(None))
            )

        if status:
            query = query.where(Order.status == status)
        if q:
            needle = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            query = query.where(
                Order.internal_number.ilike(needle, escape="\\")
                | Order.customer_name.ilike(needle, escape="\\")
                | Order.customer_phone.ilike(needle, escape="\\")
                | Order.ttn_number.ilike(needle, escape="\\")
                | Order.external_order_id.ilike(needle, escape="\\")
            )

        total = self.db.scalar(select(func.count()).select_from(query.subquery()))
        rows = self.db.execute(
            query.order_by(Order.created_at.desc(), Order.id).offset(offset).limit(limit)
        ).scalars().all()
        return rows, total

    def packer_orders(self, offset: int = 0, limit: int = 50):
        """Packer projection: orders ready for packing, no cost_price_snapshot / total_amount."""
        query = select(Order).where(
            Order.workspace_id == self.workspace.id,
            Order.status.in_([OrderStatus.NEW.value, OrderStatus.CONFIRMED.value, OrderStatus.PACKING.value]),
        )
        total = self.db.scalar(select(func.count()).select_from(query.subquery()))
        rows = self.db.execute(
            query.order_by(Order.created_at.asc(), Order.id).offset(offset).limit(limit)
        ).scalars().all()
        return rows, total

    def _user_role(self, user: User) -> str:
        from app.models.saas import Membership

        member = self.db.scalar(
            select(Membership).where(
                Membership.workspace_id == self.workspace.id, Membership.user_id == user.id
            )
        )
        return member.role if member else "viewer"

    def _release_stock_reservations(self, order_id: str):
        """Cancel all active stock reservations for an order (release back to available)."""
        from app.models.inventory import ReservationStatus, StockReservation

        reservations = self.db.execute(
            select(StockReservation).where(
                StockReservation.workspace_id == self.workspace.id,
                StockReservation.order_id == order_id,
                StockReservation.status == ReservationStatus.ACTIVE,
            )
        ).scalars().all()

        inv = InventoryService(self.db, self.workspace, self.user)
        for res in reservations:
            inv.transition(res.id, "cancel")

    def _consume_stock_reservations(self, order_id: str):
        """Fulfill all active stock reservations (move reserved -> shipped physical out)."""
        from app.models.inventory import ReservationStatus, StockReservation

        reservations = self.db.execute(
            select(StockReservation).where(
                StockReservation.workspace_id == self.workspace.id,
                StockReservation.order_id == order_id,
                StockReservation.status == ReservationStatus.ACTIVE,
            )
        ).scalars().all()

        inv = InventoryService(self.db, self.workspace, self.user)
        for res in reservations:
            inv.transition(res.id, "fulfill")

    def _enqueue_outbox(self, *, aggregate_type: str, aggregate_id: str, event_type: str, payload: dict):
        from app.services.inventory import fingerprint

        self.db.add(
            OutboxEvent(
                workspace_id=self.workspace.id,
                aggregate_type=aggregate_type,
                aggregate_id=aggregate_id,
                event_type=event_type,
                payload=payload,
                status=OutboxStatus.PENDING,
                retry_count=0,
                next_attempt_at=datetime.now(UTC).replace(tzinfo=None),
            )
        )