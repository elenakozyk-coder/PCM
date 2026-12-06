"""Transactional inventory. Callers own commit/rollback, including audit and ledger."""
from datetime import UTC, datetime, timedelta
import hashlib
import json

from sqlalchemy import func, select, update

from app.models.inventory import ChangeType, ProductFamily, ProductVariant, ReservationStatus, StockBalance, StockLedger, StockReservation, Warehouse
from app.models.saas import Card, Workspace
from app.services.product_lifecycle import audit_context, record_audit
from app.services.rbac import require_permission
from app.services.saas_core import lock_workspace
from app.services.security import fail


MAX_STOCK = 1_000_000_000


def utc(value):
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def data(value):
    result = {column.key: getattr(value, column.key) for column in value.__table__.columns}
    for key, item in result.items():
        if isinstance(item, datetime):
            result[key] = utc(item).isoformat().replace("+00:00", "Z")
    return result


def fingerprint(payload):
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class InventoryService:
    def __init__(self, db, workspace: Workspace, user=None, *, source="inventory"):
        self.db, self.workspace, self.user = db, workspace, user
        audit_context(db, user, source=source)

    def begin(self, permission="inventory:write"):
        # Existing PIM mutations use this same first lock. SQLite ignores FOR
        # UPDATE, so the actual UPDATE also serializes its writers safely.
        lock_workspace(self.db, self.workspace)
        if self.user is not None:
            require_permission(self.db, self.workspace, self.user, permission)

    def owned(self, model, identifier):
        value = self.db.scalar(select(model).where(model.workspace_id == self.workspace.id, model.id == identifier))
        if value is None:
            fail(404, "Складський запис не знайдено")
        return value

    def audit(self, value, action, changes):
        record_audit(self.db, self.workspace.id, "inventory", value.id, action, changes)

    def create_warehouse(self, payload):
        self.begin("inventory:manage")
        if self.db.scalar(select(func.count()).select_from(Warehouse).where(Warehouse.workspace_id == self.workspace.id)) >= 100:
            fail(409, "Досягнуто локальної межі: 100 складів на простір")
        row = Warehouse(workspace_id=self.workspace.id, **payload.model_dump())
        self.db.add(row)
        self.db.flush()
        self.audit(row, "warehouse_create", data(row))
        return row

    def set_warehouse_state(self, identifier, is_active):
        self.begin("inventory:manage")
        row = self.owned(Warehouse, identifier)
        if not is_active and self.db.scalar(select(StockReservation.id).where(StockReservation.workspace_id == self.workspace.id, StockReservation.warehouse_id == row.id, StockReservation.status == "active").limit(1)):
            fail(409, "Спочатку завершіть або скасуйте активні резерви складу")
        before, row.is_active = row.is_active, is_active
        if before != is_active:
            self.audit(row, "warehouse_state", {"is_active": {"before": before, "after": is_active}})
            from app.services.stock_sync import enqueue_variants
            enqueue_variants(self.db, self.workspace.id, select(StockBalance.variant_id).where(StockBalance.workspace_id == self.workspace.id, StockBalance.warehouse_id == row.id))
        return row

    def create_family(self, payload):
        self.begin()
        row = ProductFamily(workspace_id=self.workspace.id, **payload.model_dump())
        self.db.add(row)
        self.db.flush()
        self.audit(row, "family_create", data(row))
        return row

    def create_variant(self, family_id, payload):
        self.begin()
        self.owned(ProductFamily, family_id)
        self.owned(Card, payload.card_id)
        existing = self.db.scalar(select(ProductVariant).where(ProductVariant.workspace_id == self.workspace.id, ProductVariant.card_id == payload.card_id))
        if existing:
            if (existing.family_id, existing.color, existing.size) != (family_id, payload.color, payload.size):
                fail(409, "Картка вже належить іншому варіанту")
            return existing
        row = ProductVariant(workspace_id=self.workspace.id, family_id=family_id, **payload.model_dump())
        self.db.add(row)
        self.db.flush()
        self.audit(row, "variant_create", data(row))
        return row

    def balance(self, warehouse_id, variant_id, *, create=False, require_active=True):
        warehouse = self.owned(Warehouse, warehouse_id)
        self.owned(ProductVariant, variant_id)
        if require_active and not warehouse.is_active:
            fail(409, "Склад неактивний")
        balance = self.db.scalar(select(StockBalance).where(StockBalance.workspace_id == self.workspace.id, StockBalance.warehouse_id == warehouse_id, StockBalance.variant_id == variant_id).with_for_update())
        if balance is None:
            if not create:
                fail(409, "Залишок для цього варіанта та складу ще не внесено")
            balance = StockBalance(workspace_id=self.workspace.id, warehouse_id=warehouse_id, variant_id=variant_id, available_quantity=0, reserved_quantity=0)
            self.db.add(balance)
            self.db.flush()
        return balance

    def change(self, balance, available_delta, reserved_delta):
        # A conditional SQL UPDATE guards nonnegative stock even independently
        # of the pessimistic lock. Balance + reservation + ledger commit together.
        available = StockBalance.available_quantity + available_delta
        reserved = StockBalance.reserved_quantity + reserved_delta
        changed = self.db.execute(update(StockBalance).where(
            StockBalance.id == balance.id, StockBalance.workspace_id == self.workspace.id,
            available >= 0, reserved >= 0, available + reserved <= MAX_STOCK,
        ).values(available_quantity=available, reserved_quantity=reserved).execution_options(synchronize_session=False))
        if changed.rowcount != 1:
            fail(409, {"code": "INSUFFICIENT_STOCK", "message": "Недостатньо доступного залишку або перевищено межу кількості"})
        self.db.refresh(balance)

    def ledger(self, balance, kind, operation_key, available_delta, reserved_delta, *, digest="", reservation=None, notes=""):
        row = StockLedger(workspace_id=self.workspace.id, warehouse_id=balance.warehouse_id, variant_id=balance.variant_id,
            reservation_id=reservation.id if reservation else None, change_type=kind, operation_key=operation_key,
            fingerprint=digest, available_delta=available_delta, reserved_delta=reserved_delta,
            available_after=balance.available_quantity, reserved_after=balance.reserved_quantity,
            actor_id=self.user.id if self.user else None, notes=notes)
        self.db.add(row)
        self.db.flush()
        self.audit(row, "stock_" + str(kind), {"available_delta": available_delta, "reserved_delta": reserved_delta, "reservation_id": row.reservation_id})
        from app.services.stock_sync import enqueue_variant
        enqueue_variant(self.db, self.workspace.id, balance.variant_id)
        return row

    def adjust(self, payload):
        self.begin()
        key, digest = "adjust:" + payload.request_key, fingerprint(payload.model_dump())
        existing = self.db.scalar(select(StockLedger).where(StockLedger.workspace_id == self.workspace.id, StockLedger.operation_key == key))
        if existing:
            if existing.fingerprint != digest:
                fail(409, "Ключ операції вже використано з іншими даними")
            return existing
        balance = self.balance(payload.warehouse_id, payload.variant_id, create=True)
        self.change(balance, payload.quantity_delta, 0)
        return self.ledger(balance, ChangeType.IMPORT, key, payload.quantity_delta, 0, digest=digest, notes=payload.notes)

    def reserve_stock_atomic(self, req):
        self.begin()
        query = select(StockReservation).where(StockReservation.workspace_id == self.workspace.id,
            StockReservation.source == req.source, StockReservation.order_id == req.order_id,
            StockReservation.order_line_id == req.order_line_id, StockReservation.warehouse_id == req.warehouse_id,
            StockReservation.variant_id == req.variant_id)
        existing = self.db.scalar(query)
        if existing:
            if (existing.quantity, existing.hold_seconds) != (req.quantity, req.hold_seconds):
                fail(409, "Резерв цієї позиції замовлення вже існує з іншими параметрами")
            return existing  # Also return terminal receipts; never reserve twice.
        balance = self.balance(req.warehouse_id, req.variant_id)
        self.change(balance, -req.quantity, req.quantity)
        now = datetime.now(UTC)
        row = StockReservation(workspace_id=self.workspace.id, **req.model_dump(), status=ReservationStatus.ACTIVE,
            expires_at=now + timedelta(seconds=req.hold_seconds), created_at=now, updated_at=now)
        self.db.add(row)
        self.db.flush()
        self.ledger(balance, ChangeType.RESERVE, "reserve:" + row.id, -req.quantity, req.quantity, reservation=row)
        return row

    def transition(self, identifier, action, *, now=None):
        self.begin()
        row = self.owned(StockReservation, identifier)
        now = utc(now or datetime.now(UTC))
        if action in {"cancel", "expire"}:
            if row.status in {"cancelled", "expired"}:
                return row
            if row.status != "active":
                fail(409, "Завершений резерв не можна скасувати")
            expired = utc(row.expires_at) <= now
            if action == "expire" and not expired:
                return row
            state, kind, available_delta, reserved_delta = ("expired" if expired else "cancelled"), ChangeType.RELEASE, row.quantity, -row.quantity
        elif action == "fulfill":
            if row.status == "fulfilled":
                return row
            if row.status != "active" or utc(row.expires_at) <= now:
                fail(409, "Резерв неактивний або строк його дії завершився")
            state, kind, available_delta, reserved_delta = "fulfilled", ChangeType.SHIP, 0, -row.quantity
        elif action == "return":
            if row.status == "returned":
                return row
            if row.status != "fulfilled":
                fail(409, "Повернути можна лише відвантажений резерв")
            state, kind, available_delta, reserved_delta = "returned", ChangeType.RETURN, row.quantity, 0
        else:
            raise ValueError("Unknown reservation transition")
        balance = self.balance(row.warehouse_id, row.variant_id, require_active=False)
        self.change(balance, available_delta, reserved_delta)
        row.status, row.updated_at = state, now
        self.ledger(balance, kind, str(kind) + ":" + row.id, available_delta, reserved_delta, reservation=row)
        return row


def expire_reservations(factory, *, limit=100):
    """Bounded scan; every expiry is rechecked under the same workspace lock."""
    now = datetime.now(UTC)
    with factory() as db:
        candidates = list(db.execute(select(StockReservation.id, StockReservation.workspace_id).join(Workspace, Workspace.id == StockReservation.workspace_id)
            .where(StockReservation.status == "active", StockReservation.expires_at <= now, Workspace.security_locked_at.is_(None))
            .order_by(StockReservation.expires_at, StockReservation.id).limit(limit)))
    completed = 0
    for identifier, workspace_id in candidates:
        with factory() as db:
            workspace = db.get(Workspace, workspace_id)
            if workspace is None:
                continue
            # A lockdown racing the scan is rechecked after the write lock.
            lock_workspace(db, workspace, allow_locked=True)
            if workspace.security_locked_at:
                continue
            current = db.get(StockReservation, identifier)
            if current is None or current.status != "active" or utc(current.expires_at) > now:
                continue
            service = InventoryService(db, workspace, source="inventory_expiry")
            service.transition(identifier, "expire", now=now)
            db.commit()
            completed += 1
    return completed


def purge_workspace_inventory(db, workspace_ids):
    """Only for expiry of an entire temporary guest workspace, never a stock edit."""
    from app.models.stock_sync import StockSyncTarget
    for model in (StockSyncTarget, StockLedger, StockReservation, StockBalance, ProductVariant, ProductFamily, Warehouse):
        db.connection().execute(model.__table__.delete().where(model.workspace_id.in_(workspace_ids)))
