import asyncio

from app.config import settings
from app.services import worker_runtime


def test_worker_topology_is_shared_and_shutdown_cancels_all_operations(monkeypatch):
    started, stopped = [], []
    async def operation():
        started.append(asyncio.current_task().get_name())
        try:
            await asyncio.Event().wait()
        finally:
            stopped.append(asyncio.current_task().get_name())
    for module, name in ((worker_runtime.queue, "worker"), (worker_runtime.queue, "janitor"),
        (worker_runtime.magic_queue, "worker"), (worker_runtime.supplier_queue, "worker"),
        (worker_runtime.security_notifications, "worker"), (worker_runtime.prom_import_queue, "worker"),
        (worker_runtime.feed_worker, "worker"), (worker_runtime.billing_worker, "worker"), (worker_runtime.inventory_worker, "worker"), (worker_runtime.stock_sync_worker, "worker")):
        monkeypatch.setattr(module, name, operation)
    monkeypatch.setattr(settings, "queue_concurrency", 2)
    async def run():
        tasks = worker_runtime.start_tasks()
        await asyncio.sleep(0)
        assert len(tasks) == 12
        await worker_runtime.stop_tasks(tasks)
        assert all(task.done() for task in tasks)
    asyncio.run(run())
    assert len(started) == len(stopped) == 12
    assert "prom-import" in started and "billing-reconciliation" in started and "inventory-expiry" in started and "stock-sync" in started


def test_unexpected_worker_exit_stops_peers_and_removes_heartbeat(tmp_path, monkeypatch):
    from app import worker
    monkeypatch.setattr(worker, "check_runtime", lambda: None)
    monkeypatch.setattr(worker, "HEARTBEAT", tmp_path / "heartbeat")
    stopped = []
    async def failed():
        raise ValueError("simulated")
    async def peer():
        try:
            await asyncio.Event().wait()
        finally:
            stopped.append(True)
    monkeypatch.setattr(worker, "start_tasks", lambda: [asyncio.create_task(failed(), name="test-failure"), asyncio.create_task(peer())])
    import pytest
    with pytest.raises(RuntimeError, match="test-failure"):
        asyncio.run(worker.run())
    assert stopped and not worker.HEARTBEAT.exists()
