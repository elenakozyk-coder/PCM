"""Claim -> safe GET -> persist send intent -> POST -> durable receipt.

No transaction or pool connection is held across HTTP. Expired send leases and
uncertain POST responses stop for human review instead of blindly replaying.
"""
import asyncio
from datetime import UTC, datetime, timedelta
import logging
import secrets

from sqlalchemy import or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.database.session import SessionLocal
from app.models.inventory import ProductVariant
from app.models.saas import Card, Membership, SyncLog, User, Workspace
from app.models.stock_sync import PromStockGate, StockSyncTarget
from app.services import prom_credentials
from app.services.integration_policy import MAX_AUTOMATIC_WAIT, read_retry_delay
from app.services.prom_integration import PromError
from app.services.prom_stock import PromStockIntegration, stock_payload
from app.services.saas_core import card_data, lock_workspace
from app.services.stock_sync import available_quantity, credential_hash, utc

LEASE_SECONDS = 90
PACE_SECONDS = 5  # PCM stock-sync pacing, not a claim about Prom's official quota.


def valid_owner(db, workspace):
    user = db.get(User, workspace.owner_id)
    member = db.scalar(select(Membership.id).where(Membership.workspace_id == workspace.id, Membership.user_id == workspace.owner_id, Membership.role == "owner"))
    return bool(user and user.is_active and not user.is_guest and member)


def log_result(db, row, status, message):
    variant = db.get(ProductVariant, row.variant_id)
    card = db.get(Card, variant.card_id) if variant else None
    snapshot = card_data(card) if card else {"sku": row.sku}
    snapshot.update(stock_sync_id=row.id, quantity_in_stock=row.sent_quantity, stock_version=row.sent_version, prom_product_id=row.remote_id)
    db.add(SyncLog(workspace_id=row.workspace_id, card_id=card.id if card else None,
        destination="prom_stock", status=status, severity="info" if status == "success" else "warning",
        message=message, snapshot=snapshot))


def release_gate(db, row, claim, *, delay=PACE_SECONDS, pause=False):
    gate = db.get(PromStockGate, row.credential_hash)
    if gate and gate.claim_id == claim:
        gate.claim_id = gate.claimed_until = None
        gate.next_attempt_at = max(utc(gate.next_attempt_at), datetime.now(UTC) + timedelta(seconds=delay))
        gate.paused = gate.paused or pause


def recover_expired():
    now = datetime.now(UTC)
    with SessionLocal() as db:
        row = db.scalar(select(StockSyncTarget).where(StockSyncTarget.status.in_(["reading", "sending"]),
            StockSyncTarget.claimed_until <= now).order_by(StockSyncTarget.claimed_until).limit(1))
        if row is None:
            return False
        workspace = db.get(Workspace, row.workspace_id)
        lock_workspace(db, workspace, allow_locked=True)
        db.refresh(row)
        if row.status not in {"reading", "sending"} or utc(row.claimed_until) > now:
            return True
        claim = row.claim_id
        if row.status == "sending":
            row.status = "unknown"
            row.last_message = "Процес зупинився після підготовки відправки. Перевірте залишок у Prom перед ручним відновленням"
            log_result(db, row, "unknown", row.last_message)
            release_gate(db, row, claim, delay=300)
        else:
            row.status = "queued" if row.enabled else "cancelled"
            row.last_message = "Відновлено після перерваного читання; POST ще не готувався"
            release_gate(db, row, claim)
        row.claim_id = row.claimed_until = None
        row.updated_at = now
        db.commit()
    return True


def claim_one():
    now = datetime.now(UTC)
    with SessionLocal() as db:
        # Bounded scan avoids one busy credential starving unrelated shops.
        candidates = list(db.scalars(select(StockSyncTarget.id).join(Workspace).where(
            StockSyncTarget.enabled.is_(True), StockSyncTarget.status.in_(["queued", "waiting"]),
            StockSyncTarget.next_attempt_at <= now, Workspace.security_locked_at.is_(None)
        ).order_by(StockSyncTarget.next_attempt_at, StockSyncTarget.id).limit(100)))
    for identifier in candidates:
        with SessionLocal() as db:
            row = db.get(StockSyncTarget, identifier)
            if row is None:
                continue
            workspace = db.get(Workspace, row.workspace_id)
            lock_workspace(db, workspace, allow_locked=True)
            db.refresh(row)
            if workspace.security_locked_at or not row.enabled or row.status not in {"queued", "waiting"} or utc(row.next_attempt_at) > now:
                continue
            try:
                if not valid_owner(db, workspace):
                    raise ValueError()
                token = prom_credentials.read_token(db, workspace)
                if credential_hash(token) != row.credential_hash:
                    raise ValueError()
                variant = db.get(ProductVariant, row.variant_id)
                card = db.get(Card, variant.card_id)
                if card is None or card.sku != row.sku:
                    raise ValueError()
            except Exception:
                row.status, row.last_message = "paused", "Токен, SKU або доступ власника змінено. Перевірте прив’язку перед продовженням"
                log_result(db, row, "error", row.last_message)
                db.commit()
                continue
            insert = sqlite_insert if db.bind.dialect.name == "sqlite" else pg_insert
            db.execute(insert(PromStockGate).values(credential_hash=row.credential_hash, next_attempt_at=now, paused=False).on_conflict_do_nothing())
            claim = secrets.token_hex(16)
            lease = now + timedelta(seconds=LEASE_SECONDS)
            changed = db.execute(update(PromStockGate).where(PromStockGate.credential_hash == row.credential_hash,
                PromStockGate.paused.is_(False), PromStockGate.next_attempt_at <= now,
                or_(PromStockGate.claimed_until.is_(None), PromStockGate.claimed_until <= now)
            ).values(claim_id=claim, claimed_until=lease, next_attempt_at=now + timedelta(seconds=PACE_SECONDS)))
            if changed.rowcount != 1:
                gate = db.get(PromStockGate, row.credential_hash, populate_existing=True)
                row.next_attempt_at = max(now + timedelta(seconds=PACE_SECONDS), utc(gate.next_attempt_at))
                row.status = "paused" if gate.paused else "waiting"
                row.last_message = "Канал потребує перевірки обмежень API" if gate.paused else "Очікує вільного вікна відправки для цього токена"
                db.commit()
                continue
            row.status, row.claim_id, row.claimed_until, row.updated_at = "reading", claim, lease, now
            row.sent_version = row.sent_quantity = None
            row.last_message = "Перевіряємо SKU та поточний залишок у Prom"
            result = {"id": row.id, "claim": claim, "token": token, "remote_id": row.remote_id, "sku": row.sku}
            db.commit()
            return result
    return None


def prepare_send(claim, remote):
    with SessionLocal() as db:
        row = db.get(StockSyncTarget, claim["id"])
        if row is None:
            return None
        workspace = db.get(Workspace, row.workspace_id)
        lock_workspace(db, workspace, allow_locked=True)
        db.refresh(row)
        if row.status != "reading" or row.claim_id != claim["claim"] or utc(row.claimed_until) <= datetime.now(UTC):
            return None
        variant = db.get(ProductVariant, row.variant_id)
        card = db.get(Card, variant.card_id)
        try:
            allowed = (not workspace.security_locked_at and row.enabled and valid_owner(db, workspace) and card and card.sku == row.sku
                and credential_hash(prom_credentials.read_token(db, workspace)) == row.credential_hash)
        except Exception:
            allowed = False
        if not allowed:
            row.status, row.last_message = "paused", "Відправку зупинено: стан простору, доступ або прив’язку змінено"
            log_result(db, row, "error", row.last_message)
            release_gate(db, row, claim["claim"])
            row.claim_id = row.claimed_until = None
            db.commit()
            return None
        gate = db.get(PromStockGate, row.credential_hash)
        if gate.claim_id != claim["claim"] or utc(gate.claimed_until) <= datetime.now(UTC):
            return None
        quantity = available_quantity(db, row.workspace_id, row.variant_id)
        payload = stock_payload(row.remote_id, quantity)
        row.sent_quantity, row.sent_version = quantity, row.desired_version
        if (type(remote.get("quantity_in_stock")) is int and remote["quantity_in_stock"] == quantity
            and remote.get("in_stock") is payload["in_stock"] and remote.get("presence") == payload["presence"]):
            row.status, row.acknowledged_version, row.acknowledged_quantity = "success", row.sent_version, quantity
            row.last_synced_at, row.attempts = datetime.now(UTC), 0
            row.last_message = "Prom уже має актуальний залишок; повторний POST не потрібен"
            log_result(db, row, "success", row.last_message)
            release_gate(db, row, claim["claim"])
            row.claim_id = row.claimed_until = None
            db.commit()
            return None
        row.status, row.last_message = "sending", "Підготовлено відправку залишку в Prom"
        row.claimed_until = gate.claimed_until = datetime.now(UTC) + timedelta(seconds=LEASE_SECONDS)
        db.commit()  # A crash after this point is uncertain, even before socket send.
        return quantity


def finish(claim, error=None):
    with SessionLocal() as db:
        row = db.get(StockSyncTarget, claim["id"])
        if row is None:
            return
        workspace = db.get(Workspace, row.workspace_id)
        lock_workspace(db, workspace, allow_locked=True)
        db.refresh(row)
        if row.claim_id != claim["claim"] or row.status not in {"reading", "sending"}:
            return
        sending = row.status == "sending"
        now = datetime.now(UTC)
        delay, pause = PACE_SECONDS, False
        if error is None:
            row.acknowledged_version, row.acknowledged_quantity = row.sent_version, row.sent_quantity
            row.last_synced_at, row.attempts = now, 0
            row.status = "queued" if row.desired_version > row.sent_version else "success"
            row.last_message = "Prom підтвердив оновлення залишку" + ("; є нові складські зміни" if row.status == "queued" else "")
            log_result(db, row, "success", row.last_message)
        else:
            if not isinstance(error, PromError):
                error = PromError("Внутрішній збій відправки. Перевірте результат у Prom" if sending else "Не вдалося прочитати Prom", status="unknown" if sending else "error", retryable=not sending)
            row.attempts += 1
            row.last_message = error.message
            retryable = error.status != "unknown" and (error.retryable or error.http_status == 429)
            retry_delay = read_retry_delay(row.attempts, error.retry_after) if retryable else None
            if error.status == "unknown":
                row.status, delay = "unknown", 300
            elif retry_delay is not None:
                row.status, delay = "waiting", retry_delay
            else:
                row.status, delay = "error", 300
            if error.retry_after is not None:
                delay = max(delay, error.retry_after)
                if error.retry_after > MAX_AUTOMATIC_WAIT:
                    pause = True
            row.next_attempt_at = now + timedelta(seconds=delay)
            log_result(db, row, "unknown" if row.status == "unknown" else "error", row.last_message)
        row.updated_at = now
        release_gate(db, row, claim["claim"], delay=delay, pause=pause)
        row.claim_id = row.claimed_until = None
        db.commit()


async def process_one():
    if recover_expired():
        return True
    claim = claim_one()
    if claim is None:
        return False
    try:
        integration = PromStockIntegration(claim["token"])
        remote = await integration.read(claim["remote_id"], claim["sku"])
        quantity = prepare_send(claim, remote)
        if quantity is not None:
            await integration.write(claim["remote_id"], quantity)
            finish(claim)
    except asyncio.CancelledError:
        raise  # Persisted read/send lease is recovered by a later worker.
    except Exception as error:
        finish(claim, error)
    return True


async def worker():
    while True:
        try:
            found = await process_one()
            await asyncio.sleep(0.2 if found else 2)
        except asyncio.CancelledError:
            raise
        except Exception:
            logging.getLogger(__name__).warning("Stock-sync worker unavailable; durable intent retained")
            await asyncio.sleep(3)
