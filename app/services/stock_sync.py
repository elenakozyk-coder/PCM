"""Stock changes and delivery intent commit together; network runs in a worker."""
from collections.abc import Iterable
from datetime import UTC, datetime
import hashlib

from sqlalchemy import case, func, select, update
from sqlalchemy.sql import Selectable

from app.models.inventory import ProductVariant, StockBalance, Warehouse
from app.models.saas import Card
from app.models.stock_sync import PromStockGate, StockSyncTarget
from app.services import prom_credentials
from app.services.product_lifecycle import audit_context, record_audit
from app.services.rbac import require_permission
from app.services.saas_core import lock_workspace
from app.services.security import fail, require_account


def utc(value):
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def credential_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def active_totals(workspace_id):
    return select(StockBalance.variant_id, func.sum(StockBalance.available_quantity).label("quantity")).join(
        Warehouse, Warehouse.id == StockBalance.warehouse_id).where(
        StockBalance.workspace_id == workspace_id, Warehouse.is_active.is_(True)).group_by(StockBalance.variant_id).subquery()


def available_quantity(db, workspace_id, variant_id):
    return int(db.scalar(select(func.coalesce(func.sum(StockBalance.available_quantity), 0)).join(
        Warehouse, Warehouse.id == StockBalance.warehouse_id).where(
        StockBalance.workspace_id == workspace_id, StockBalance.variant_id == variant_id, Warehouse.is_active.is_(True))))


def enqueue_variants(db, workspace_id: str, variant_ids: Iterable[str] | Selectable) -> int:
    """Атомарно інкрементує desired_version під песимістичним блокуванням FOR UPDATE."""
    # Never unpause unknown/error receipts or reset a provider cooldown on edits.
    if isinstance(variant_ids, Selectable):
        variant_filter = variant_ids
    else:
        unique_ids = sorted({str(vid) for vid in variant_ids if vid})
        if not unique_ids:
            return 0
        variant_filter = unique_ids

    # 1. Детерміноване блокування рядків за id, щоб унеможливити deadlocks та втрату інкрементів.
    locked_stmt = (
        select(StockSyncTarget.id)
        .where(
            StockSyncTarget.workspace_id == workspace_id,
            StockSyncTarget.enabled.is_(True),
            StockSyncTarget.variant_id.in_(variant_filter),
        )
        .order_by(StockSyncTarget.id.asc())
        .with_for_update()
    )
    target_ids = list(db.scalars(locked_stmt).all())
    if not target_ids:
        return 0

    # 2. Атомарне оновлення заблокованих рядків.
    result = db.execute(
        update(StockSyncTarget)
        .where(StockSyncTarget.id.in_(target_ids))
        .values(
            desired_version=StockSyncTarget.desired_version + 1,
            status=case((StockSyncTarget.status.in_(["success", "cancelled"]), "queued"), else_=StockSyncTarget.status),
            updated_at=datetime.now(UTC),
        )
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount or 0)


def enqueue_variant(db, workspace_id, variant_id):
    enqueue_variants(db, workspace_id, [variant_id])


def target_data(row):
    fields = ("id", "variant_id", "destination", "remote_id", "sku", "enabled", "status", "desired_version", "acknowledged_version",
              "attempts", "sent_quantity", "acknowledged_quantity", "last_message", "next_attempt_at", "last_synced_at", "updated_at")
    return {name: utc(value).isoformat().replace("+00:00", "Z") if isinstance(value := getattr(row, name), datetime) else value for name in fields}


def configure(db, workspace, user, variant_id, payload):
    require_account(user)
    lock_workspace(db, workspace)
    require_permission(db, workspace, user, "inventory:manage")
    variant = db.scalar(select(ProductVariant).where(ProductVariant.id == variant_id, ProductVariant.workspace_id == workspace.id))
    if not variant:
        fail(404, "Варіант не знайдено")
    card = db.scalar(select(Card).where(Card.id == variant.card_id, Card.workspace_id == workspace.id))
    row = db.scalar(select(StockSyncTarget).where(StockSyncTarget.workspace_id == workspace.id, StockSyncTarget.variant_id == variant_id))
    if row and row.status in {"reading", "sending"}:
        fail(409, "Дочекайтеся завершення поточної відправки")
    if row and row.status == "unknown":
        fail(409, "Спочатку перевірте невідомий результат попередньої відправки")
    if payload.enabled:
        if card.status not in {"confirmed", "synced"}:
            fail(409, "Перед увімкненням синхронізації підтвердьте картку каталогу")
        token_hash = credential_hash(prom_credentials.read_token(db, workspace))
    else:
        token_hash = row.credential_hash if row else ""
    if row and (row.remote_id, row.sku, row.credential_hash, row.enabled) == (payload.remote_id, card.sku, token_hash, payload.enabled):
        return row
    if payload.enabled and available_quantity(db, workspace.id, variant_id) == 0 and not payload.acknowledge_zero:
        fail(409, "Підтвердьте нульовий доступний залишок: товар у Prom буде позначено відсутнім")
    if row is None:
        row = StockSyncTarget(workspace_id=workspace.id, variant_id=variant.id, remote_id=payload.remote_id, sku=card.sku,
            credential_hash=token_hash, enabled=payload.enabled, status="queued" if payload.enabled else "cancelled",
            desired_version=1, acknowledged_version=0)
        db.add(row)
    else:
        identity_changed = (row.remote_id, row.sku, row.credential_hash) != (payload.remote_id, card.sku, token_hash)
        row.remote_id, row.sku, row.credential_hash, row.enabled = payload.remote_id, card.sku, token_hash, payload.enabled
        if identity_changed:
            row.acknowledged_version = 0
            row.acknowledged_quantity = row.last_synced_at = None
        row.desired_version += 1
        if row.status != "unknown":
            row.status = "queued" if payload.enabled else "cancelled"
        row.attempts, row.next_attempt_at, row.updated_at = 0, datetime.now(UTC), datetime.now(UTC)
    row.last_message = "Очікує перевірки SKU в Prom" if payload.enabled else "Автоматичну синхронізацію вимкнено"
    db.flush()
    audit_context(db, user, source="stock_sync")
    record_audit(db, workspace.id, "stock_sync", row.id, "configure", {"enabled": payload.enabled, "remote_id": payload.remote_id})
    return row


def retry(db, workspace, user, target_id, payload):
    require_account(user)
    lock_workspace(db, workspace)
    require_permission(db, workspace, user, "inventory:manage")
    row = db.scalar(select(StockSyncTarget).where(StockSyncTarget.id == target_id, StockSyncTarget.workspace_id == workspace.id))
    if row is None:
        fail(404, "Синхронізацію не знайдено")
    if payload.disable_after_review:
        if row.status != "unknown" or not payload.acknowledge_unknown:
            fail(409, "Спочатку підтвердьте звірку невідомого результату")
        row.enabled, row.status = False, "cancelled"
        row.last_message = "Власник підтвердив ручну звірку невідомого результату; автоматичну синхронізацію вимкнено без нової відправки"
        row.updated_at = datetime.now(UTC)
        audit_context(db, user, source="stock_sync")
        record_audit(db, workspace.id, "stock_sync", row.id, "disable_after_review", {"acknowledge_unknown": True})
        return row
    if not row.enabled or row.status in {"reading", "sending"}:
        fail(409, "Увімкніть підключення та дочекайтеся поточної відправки")
    if row.status == "unknown" and not payload.acknowledge_unknown:
        fail(409, "Підтвердьте, що перевірили результат у кабінеті Prom")
    if credential_hash(prom_credentials.read_token(db, workspace)) != row.credential_hash:
        fail(409, "Токен змінено. Вимкніть і заново налаштуйте відповідність SKU")
    gate = db.get(PromStockGate, row.credential_hash)
    now = datetime.now(UTC)
    if gate and ((gate.claimed_until and utc(gate.claimed_until) > now) or utc(gate.next_attempt_at) > now):
        fail(409, "Пауза провайдера ще триває. Повторіть після вказаного строку")
    if gate and gate.paused:
        if not payload.acknowledge_rate_limit:
            fail(409, "Підтвердьте перевірку обмежень API Prom перед відновленням каналу")
        gate.paused = False
    row.status, row.attempts, row.next_attempt_at, row.updated_at = "queued", 0, now, now
    row.last_message = "Ручне відновлення: буде надіслано актуальну доступну кількість"
    audit_context(db, user, source="stock_sync")
    record_audit(db, workspace.id, "stock_sync", row.id, "resume", {"acknowledge_unknown": payload.acknowledge_unknown, "acknowledge_rate_limit": payload.acknowledge_rate_limit})
    return row
