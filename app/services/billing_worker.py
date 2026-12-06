"""Recover missed callbacks using provider reads; this worker never initiates charges."""
import asyncio
from datetime import UTC, datetime, timedelta
import logging
from sqlalchemy import select, update
from fastapi import HTTPException
from app.config import settings
from app.database.session import SessionLocal
from app.models.billing import CheckoutOrder
from app.services import billing, monobank_gateway as gateway

logger = logging.getLogger(__name__)


def sweep():
    if not gateway.ready(): return
    now = datetime.now(UTC).replace(tzinfo=None)
    with SessionLocal() as db:
        identifiers = list(db.scalars(select(CheckoutOrder.id).where(CheckoutOrder.provider_id.is_not(None),
            CheckoutOrder.test_mode == settings.monobank_test_mode, CheckoutOrder.next_check_at <= now,
            CheckoutOrder.status.in_(["open", "paid", "uncertain"])).order_by(CheckoutOrder.next_check_at).limit(10)))
    for identifier in identifiers:
        with SessionLocal() as db:
            # A persisted lease allows multiple backend workers without duplicate poll storms.
            changed = db.execute(update(CheckoutOrder).where(CheckoutOrder.id == identifier, CheckoutOrder.next_check_at <= now)
                .values(next_check_at=now + timedelta(minutes=5)))
            db.commit()
            if changed.rowcount != 1: continue
            order = db.get(CheckoutOrder, identifier)
            try:
                billing.refresh_order(db, order)
            except (gateway.MonobankError, HTTPException):
                db.rollback()
                # No bank payload, token, callback URL or card details enter logs.
                logger.warning("Monobank status reconciliation deferred for order %s", identifier)


async def worker():
    while True:
        try: await asyncio.to_thread(sweep)
        except asyncio.CancelledError: raise
        except Exception: logger.warning("Billing reconciliation deferred")
        await asyncio.sleep(30)
