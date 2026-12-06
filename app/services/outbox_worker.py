"""Transactional outbox worker: pending події з експоненційним бекофом (5/10/15 хв + jitter)."""
import asyncio
import json
import logging
import random
from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import select

from app.config import settings
from app.database.session import SessionLocal
from app.models.orders import OutboxEvent, OutboxStatus
from app.models.saas import Connection, Workspace
from app.services.prom_credentials import read_token
from app.services.stock_sync import enqueue_variants
from app.services.security import cipher

logger = logging.getLogger(__name__)

MAX_RETRIES = 5
BACKOFF_MINUTES = [5, 10, 15]
POLL_SECONDS = 2
WEBHOOK_TIMEOUT = 10.0


def _backoff_delay(retry_count: int) -> timedelta:
    """Експоненційний бекоф: 5 / 10 / 15 хвилин + jitter до ±30 сек."""
    idx = min(retry_count, len(BACKOFF_MINUTES) - 1)
    base_minutes = BACKOFF_MINUTES[idx]
    jitter = random.randint(-30, 30)
    return timedelta(minutes=base_minutes, seconds=jitter)


def process_outbox(limit: int = 50) -> int:
    """Обробити пачку pending подій. Повертає кількість оброблених."""
    now = datetime.now(UTC).replace(tzinfo=None)
    processed = 0

    with SessionLocal() as db:
        rows = db.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.status == OutboxStatus.PENDING,
                OutboxEvent.next_attempt_at <= now,
            )
            .order_by(OutboxEvent.created_at.asc(), OutboxEvent.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
        ).scalars().all()

        for event in rows:
            event.status = OutboxStatus.PROCESSING
            event.retry_count += 1
            db.add(event)
            db.flush()

            try:
                _deliver(event, db)
                event.status = OutboxStatus.SENT
                event.sent_at = now
                db.add(event)
                processed += 1
            except Exception as exc:  # noqa: BLE001 — delivery failures are expected and retried
                delay = _backoff_delay(event.retry_count)
                if event.retry_count >= MAX_RETRIES:
                    event.status = OutboxStatus.FAILED
                    event.error_message = str(exc)[:2000]
                else:
                    event.status = OutboxStatus.PENDING
                    event.next_attempt_at = now + delay
                    event.error_message = str(exc)[:2000]
                db.add(event)

        db.commit()

    return processed


def _deliver(event: OutboxEvent, db) -> None:
    """Доставка події зовнішній системі."""
    if event.event_type == "stock.changed":
        _deliver_stock_changed(event, db)
    elif event.event_type == "order.status_updated":
        _deliver_order_status_updated(event, db)
    else:
        logger.warning("Unknown outbox event type: %s", event.event_type)


def _deliver_stock_changed(event: OutboxEvent, db) -> None:
    """Складська подія: варіанти уже в черзі через enqueue_variants.
    Ця доставка лише логує успіх для моніторингу.
    """
    workspace = db.get(Workspace, event.workspace_id)
    if not workspace:
        raise RuntimeError(f"Workspace {event.workspace_id} not found")
    # Stock sync targets are already enqueued by order_service.ingest_external_order
    # via enqueue_variants. Nothing more to do here.
    logger.info("Outbox stock.changed processed for workspace %s, order %s", event.workspace_id, event.payload.get("order_id"))


def _deliver_order_status_updated(event: OutboxEvent, db) -> None:
    """Надіслати вебхук про зміну статусу замовлення на маркетплейси."""
    workspace = db.get(Workspace, event.workspace_id)
    if not workspace:
        raise RuntimeError(f"Workspace {event.workspace_id} not found")

    payload = event.payload
    channel = payload.get("channel")
    if not channel:
        return  # No channel info, nothing to deliver

    # Find webhook configuration for this channel
    connection = db.scalar(
        select(Connection).where(
            Connection.workspace_id == workspace.id,
            Connection.destination == channel,
        )
    )
    if not connection or not connection.config:
        return  # No webhook configured for this channel

    webhook_url = connection.config.get("webhook_url")
    if not webhook_url:
        return

    secret = connection.config.get("webhook_secret", "")
    _send_webhook(webhook_url, payload, secret, channel)


def _send_webhook(url: str, payload: dict, secret: str, channel: str) -> None:
    """Надіслати вебхук на маркетплейс."""
    import hmac
    import hashlib

    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "SKU-PRIM-Outbox/1.0",
    }
    if secret:
        signature = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
        headers["X-Signature"] = signature

    with httpx.Client(timeout=WEBHOOK_TIMEOUT, follow_redirects=True) as client:
        response = client.post(url, content=body, headers=headers)
        response.raise_for_status()


async def worker() -> None:
    """Цикл воркеру: постійно опрацьовує pending події з інтервалом POLL_SECONDS."""
    while True:
        try:
            found = await asyncio.to_thread(process_outbox)
            await asyncio.sleep(POLL_SECONDS if found else 5)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Outbox worker failed")
            await asyncio.sleep(5)