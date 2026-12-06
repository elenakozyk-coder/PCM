"""Shared task topology for local combined mode and the dedicated worker process."""
import asyncio

from app.config import settings
from app.services import billing_worker, feed_worker, inventory_worker, magic_queue, prom_import_queue, queue, security_notifications, stock_sync_worker, supplier_queue


def start_tasks():
    operations = [("ai-batch-" + str(n), queue.worker) for n in range(settings.queue_concurrency)]
    operations += [("ai-editor-" + str(n), magic_queue.worker) for n in range(settings.queue_concurrency)]
    operations += [("cleanup", queue.janitor), ("supplier-import", supplier_queue.worker),
                   ("security-notifications", security_notifications.worker), ("prom-import", prom_import_queue.worker),
                   ("xml-feeds", feed_worker.worker), ("billing-reconciliation", billing_worker.worker),
                   ("inventory-expiry", inventory_worker.worker), ("stock-sync", stock_sync_worker.worker)]
    return [asyncio.create_task(operation(), name=name) for name, operation in operations]


async def stop_tasks(tasks):
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
