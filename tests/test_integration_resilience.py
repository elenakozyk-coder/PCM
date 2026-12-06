import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from app.models.omnichannel import PromImport
from app.services import prom_import_queue, prom_integration
from app.services.integration_policy import MAX_AUTOMATIC_WAIT, read_retry_delay
from app.services.prom_integration import PromError, PromIntegration, retry_seconds
from test_pcm_phase4 import account, create_import, due
from test_saas import environment


def test_retry_schedule_is_bounded_and_never_shortens_server_retry_after():
    assert [read_retry_delay(n, jitter_seconds=0) for n in range(1, 5)] == [300, 600, 900, None]
    assert read_retry_delay(1, 1200, jitter_seconds=0) == 1200
    assert read_retry_delay(1, MAX_AUTOMATIC_WAIT + 1) is None
    assert retry_seconds(str(MAX_AUTOMATIC_WAIT * 3)) == MAX_AUTOMATIC_WAIT + 1
    assert retry_seconds("invalid") is None


def test_entire_read_and_uncertain_write_have_hard_deadlines(monkeypatch):
    monkeypatch.setattr(prom_integration, "REQUEST_TIMEOUT", 0.02)
    calls = []
    async def slow(request):
        calls.append(request.method)
        await asyncio.sleep(0.2)
        return httpx.Response(200, json={"products": []})
    async def run(method):
        async with httpx.AsyncClient(transport=httpx.MockTransport(slow)) as client:
            with pytest.raises(PromError) as error:
                await PromIntegration("test-only-token").request(client, method, "/products/list")
            assert error.value.retryable is (method == "GET")
            assert error.value.status == ("error" if method == "GET" else "unknown")
    asyncio.run(run("GET")); asyncio.run(run("POST"))
    assert calls == ["GET", "POST"]  # No write retries.


def test_oversized_response_is_not_loaded_or_reported_as_success(monkeypatch):
    monkeypatch.setattr(prom_integration, "MAX_RESPONSE_BYTES", 16)
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, content=b"x" * 32))) as client:
            with pytest.raises(PromError, match="") as error:
                await PromIntegration("test-only-token").request(client, "POST", "/products/edit")
            assert error.value.status == "unknown"
    asyncio.run(run())


def test_outage_stops_a_whole_operation_without_hitting_every_sku(monkeypatch):
    provider = PromIntegration("test-only-token")
    request = AsyncMock(side_effect=PromError("503", http_status=503, retryable=True))
    monkeypatch.setattr(provider, "request", request)
    async def run():
        return [row async for row in provider.push_products([
            {"id":str(n), "sku":f"sku-{n}", "title":"Product", "description":"Product", "price":"1", "currency":"UAH"}
            for n in range(50)
        ], {})]
    items = asyncio.run(run())
    assert request.await_count == 1 and len(items) == 50
    assert {item["status"] for item in items} == {"error"}
    assert items[-1]["message"] == items[1]["message"]
    assert items[0]["message"] == "503"


def test_read_outages_are_persisted_for_5_10_15_minutes_then_stop(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    job = create_import(client, base)
    provider = AsyncMock(side_effect=PromError("Unavailable", http_status=503, retryable=True))
    monkeypatch.setattr(PromIntegration, "product_page", provider)
    for attempt, delay in enumerate((300, 600, 900), 1):
        before = datetime.now(UTC).replace(tzinfo=None)
        assert asyncio.run(prom_import_queue.process_one())
        with factory() as db:
            row = db.get(PromImport, job["id"])
            assert row.status == "waiting" and row.failures == attempt
            assert before + timedelta(seconds=delay) <= row.next_attempt <= datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=delay + 30)
        assert not asyncio.run(prom_import_queue.process_one())
        due(factory, job["id"])
    assert asyncio.run(prom_import_queue.process_one())
    with factory() as db:
        assert db.get(PromImport, job["id"]).status == "failed"
    assert not asyncio.run(prom_import_queue.process_one())
    assert provider.await_count == 4


def test_network_timeout_retries_read_but_long_cooldown_requires_manual_resume(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    job = create_import(client, base)
    provider = AsyncMock(side_effect=PromError("Network unavailable", retryable=True))
    monkeypatch.setattr(PromIntegration, "product_page", provider)
    assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/prom/imports/" + job["id"]).json()["status"] == "waiting"
    due(factory, job["id"])
    provider.side_effect = PromError("Long cooldown", http_status=429, retry_after=MAX_AUTOMATIC_WAIT + 1)
    assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/prom/imports/" + job["id"]).json()["status"] == "failed"


def test_database_outage_keeps_the_job_and_recovery_can_complete_it(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    job = create_import(client, base)
    provider = AsyncMock(return_value={"products": []})
    monkeypatch.setattr(PromIntegration, "product_page", provider)
    def unavailable():
        raise OperationalError("SELECT", {}, Exception("Simulated database outage"))
    with monkeypatch.context() as patch:
        patch.setattr(prom_import_queue, "SessionLocal", unavailable)
        with pytest.raises(OperationalError): asyncio.run(prom_import_queue.process_one())
    assert provider.await_count == 0
    assert client.get(base + "/prom/imports/" + job["id"]).json()["status"] == "queued"
    assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/prom/imports/" + job["id"]).json()["status"] == "completed"
