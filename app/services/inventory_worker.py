"""Expiry is persisted; restarts or repeated scans cannot release stock twice."""
import asyncio
import logging

from app.database.session import SessionLocal
from app.services.inventory import expire_reservations

logger = logging.getLogger(__name__)


async def worker():
    while True:
        try:
            completed = await asyncio.to_thread(expire_reservations, SessionLocal, limit=100)
            await asyncio.sleep(0.1 if completed == 100 else 15)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Inventory expiry failed; reservations remain persisted")
            await asyncio.sleep(15)
