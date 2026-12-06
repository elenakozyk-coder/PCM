"""Run durable jobs outside the API: python -m app.worker. --check is read-only."""
import argparse
import asyncio
import logging
from pathlib import Path
import signal
import tempfile
import time

import app.models  # noqa: F401
from sqlalchemy import inspect, text

from app.database.session import engine
from app.services.production import validate_configuration
from app.services.secret_cipher import encryption_key
from app.services.security import signing_key
from app.services.worker_runtime import start_tasks, stop_tasks

HEARTBEAT = Path(tempfile.gettempdir()) / "pcm-worker.heartbeat"


def check_runtime():
    signing_key()
    validate_configuration()
    encryption_key()
    required = ("saas_batch_items", "pcm_ai_actions", "pcm_prom_imports", "pcm_xml_feeds", "pcm_checkout_orders", "pcm_stock_balances", "pcm_stock_reservations", "pcm_stock_ledgers", "pcm_stock_sync_targets", "pcm_prom_stock_gates")
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))
        schema = inspect(connection)
        if any(not schema.has_table(name) for name in required) or "uq_cards_workspace_id" not in {index["name"] for index in schema.get_indexes("saas_cards")}:
            raise RuntimeError("Worker migrations are missing; run python -m alembic upgrade head")


async def heartbeat():
    while True:
        HEARTBEAT.write_text(str(time.time()), encoding="ascii")
        await asyncio.sleep(5)


async def run():
    check_runtime()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for value in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(value, stop.set)
        except (NotImplementedError, RuntimeError):
            pass  # asyncio.run handles Ctrl+C on Windows.
    tasks = start_tasks() + [asyncio.create_task(heartbeat(), name="heartbeat")]
    shutdown = asyncio.create_task(stop.wait(), name="shutdown")
    try:
        done, _ = await asyncio.wait([shutdown, *tasks], return_when=asyncio.FIRST_COMPLETED)
        if shutdown not in done:
            for task in done:
                if not task.cancelled() and task.exception():
                    raise RuntimeError("Background worker failed: " + task.get_name()) from task.exception()
            raise RuntimeError("Background worker stopped unexpectedly")
    finally:
        await stop_tasks([shutdown, *tasks])
        HEARTBEAT.unlink(missing_ok=True)
        engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    arguments = parser.parse_args()
    if arguments.check:
        check_runtime()
        engine.dispose()
        print("PCM worker configuration and database: OK")
    else:
        logging.basicConfig(level=logging.INFO)
        asyncio.run(run())


if __name__ == "__main__":
    main()
