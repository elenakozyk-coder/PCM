import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
import gzip
import json
from threading import Barrier
from unittest.mock import AsyncMock
from uuid import uuid4
from xml.etree.ElementTree import fromstring

import httpx
import pytest
from sqlalchemy import func, select

from app.models.inventory import StockBalance
from app.models.omnichannel import XmlFeed
from app.models.saas import Card, Membership, SyncLog, Workspace
from app.models.stock_sync import PromStockGate, StockSyncTarget
from app.schemas.inventory import StockAdjustment
from app.services import feed_builder, stock_sync_worker as worker
from app.services.inventory import InventoryService
from app.services.prom_integration import PromError
from app.services.prom_stock import PromStockIntegration, stock_payload, validate_remote
from app.services.stock_sync import utc
from test_inventory import inventory, adjustment, post, reservation
from test_saas import environment, product, register_user

TOKEN = "fictional-stock-sync-token-for-tests-only"


@pytest.fixture
def sync(inventory, monkeypatch):
    client, factory, identity, base, root, warehouse, variant, card = inventory
    monkeypatch.setattr(worker, "SessionLocal", factory)
    assert client.put(base + "/prom/connection", json={"prom_api_token": TOKEN}).status_code == 200
    assert client.post(base + "/products/review", json={"card_ids": [card["id"]], "versions": {card["id"]: card["version"]}}).status_code == 200
    adjustment(client, root, warehouse, variant, 5)
    configured = client.put(root + "/variants/" + variant["id"] + "/stock-sync/prom", json={"enabled": True, "remote_id": "123"})
    assert configured.status_code == 200, configured.text
    return (*inventory, configured.json())


def remote(quantity=99, **changes):
    return {"id": 123, "sku": "POLO-RED-XL", "is_variation": False, "variation_base_id": None,
            "quantity_in_stock": quantity, "in_stock": quantity > 0, "presence": "available" if quantity else "not_available", **changes}


def install(monkeypatch, read=None, write=None):
    reader = read if isinstance(read, AsyncMock) else AsyncMock(side_effect=read) if read else AsyncMock(return_value=remote())
    writer = write if isinstance(write, AsyncMock) else AsyncMock(side_effect=write) if write else AsyncMock()
    monkeypatch.setattr(PromStockIntegration, "read", reader)
    monkeypatch.setattr(PromStockIntegration, "write", writer)
    return reader, writer


def due(factory, target_id):
    with factory() as db:
        row = db.get(StockSyncTarget, target_id)
        row.next_attempt_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        gate = db.get(PromStockGate, row.credential_hash)
        if gate:
            gate.next_attempt_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()


def test_opt_in_review_requirement_and_scope(inventory):
    client, factory, identity, base, root, warehouse, variant, card = inventory
    adjustment(client, root, warehouse, variant, 1)
    assert client.get(root + "/stock-sync").json()["items"] == []
    url = root + "/variants/" + variant["id"] + "/stock-sync/prom"
    assert client.put(url, json={"enabled": True, "remote_id": "123"}).status_code == 409
    assert client.put(url, json={"enabled": True, "remote_id": "9223372036854775808"}).status_code == 422
    disabled = client.put(url, json={"enabled": False, "remote_id": "123"})
    assert disabled.status_code == 200 and disabled.json()["status"] == "cancelled"
    worker_identity = register_user(client, factory, "stock-scope-worker@example.com")
    with factory() as db:
        db.add(Membership(workspace_id=identity["workspaces"][0]["id"], user_id=worker_identity["user"]["id"], role="worker"))
        db.commit()
    assert client.get(root + "/stock-sync").status_code == 200
    assert client.put(url, json={"enabled": True, "remote_id": "123"}).status_code == 403
    outsider = register_user(client, factory, "stock-outsider@example.com")
    assert client.get(root + "/stock-sync").status_code == 404
    assert client.get("/api/v1/workspaces/" + outsider["workspaces"][0]["id"] + "/inventory/stock-sync").json()["items"] == []


def test_intent_and_balance_share_transaction_and_duplicate_adjustment_is_one_version(sync):
    client, factory, identity, base, root, warehouse, variant, card, target = sync
    url = root + "/variants/" + variant["id"] + "/stock-sync/prom"
    assert client.put(url, json={"enabled": True, "remote_id": "123"}).json()["desired_version"] == 1
    payload = StockAdjustment(warehouse_id=warehouse["id"], variant_id=variant["id"], quantity_delta=2, request_key=uuid4().hex, notes="Rollback")
    with factory() as db:
        InventoryService(db, db.get(Workspace, identity["workspaces"][0]["id"])).adjust(payload)
        db.rollback()
        assert db.get(StockSyncTarget, target["id"]).desired_version == 1
        assert db.scalar(select(StockBalance.available_quantity)) == 5
    adjustment(client, root, warehouse, variant, 2, "stock-sync-adjustment-1")
    adjustment(client, root, warehouse, variant, 2, "stock-sync-adjustment-1")
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).desired_version == 2
    assert client.patch(root + "/warehouses/" + warehouse["id"], json={"is_active": False}).status_code == 200
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).desired_version == 3


def test_latest_quantity_receipt_does_not_change_reviewed_content(sync, monkeypatch):
    client, factory, _, _, root, warehouse, variant, card, target = sync
    post(client, root + "/reservations", reservation(warehouse, variant))
    adjustment(client, root, warehouse, variant, 3)
    _, write = install(monkeypatch)
    assert asyncio.run(worker.process_one())
    write.assert_awaited_once_with("123", 7)
    with factory() as db:
        row = db.get(StockSyncTarget, target["id"])
        assert (row.status, row.acknowledged_version, row.acknowledged_quantity) == ("success", 3, 7)
        current = db.get(Card, card["id"])
        assert current.status == "confirmed" and current.version == 2
        log = db.scalar(select(SyncLog).where(SyncLog.destination == "prom_stock"))
        assert log.status == "success" and log.snapshot["quantity_in_stock"] == 7
    listing = client.get(root + "/stock-sync", params={"q": variant["sku"]}).json()
    assert listing["total"] == 1 and "credential_hash" not in listing["items"][0]
    assert TOKEN not in json.dumps(listing)


def test_edit_during_get_is_included_before_dispatch(sync, monkeypatch):
    client, _, _, _, root, warehouse, variant, _, _ = sync
    async def read(*args):
        adjustment(client, root, warehouse, variant, 1)
        return remote()
    _, write = install(monkeypatch, read=read)
    assert asyncio.run(worker.process_one())
    write.assert_awaited_once_with("123", 6)


def test_edit_during_post_stays_queued_for_newer_version(sync, monkeypatch):
    client, factory, _, _, root, warehouse, variant, _, target = sync
    sent = []
    async def write(identifier, quantity):
        sent.append(quantity)
        if len(sent) == 1:
            adjustment(client, root, warehouse, variant, 1)
    install(monkeypatch, write=write)
    assert asyncio.run(worker.process_one())
    with factory() as db:
        row = db.get(StockSyncTarget, target["id"])
        assert (row.status, row.desired_version, row.acknowledged_version) == ("queued", 2, 1)
    due(factory, target["id"])
    assert asyncio.run(worker.process_one())
    assert sent == [5, 6]


def test_unknown_post_is_never_replayed_by_new_stock_changes(sync, monkeypatch):
    client, factory, _, _, root, warehouse, variant, _, target = sync
    _, write = install(monkeypatch, write=AsyncMock(side_effect=PromError("Delivery unknown", status="unknown")))
    assert asyncio.run(worker.process_one())
    adjustment(client, root, warehouse, variant, 1)
    assert not asyncio.run(worker.process_one())
    write.assert_awaited_once()
    url = root + "/stock-sync/" + target["id"] + "/retry"
    assert client.post(url, json={}).status_code == 409
    assert client.post(url, json={"acknowledge_unknown": True}).status_code == 409
    due(factory, target["id"])
    assert client.post(url, json={"acknowledge_unknown": True}).json()["status"] == "queued"


def test_unknown_can_be_closed_after_manual_review_without_new_request(sync, monkeypatch):
    client, factory, _, base, root, _, variant, _, target = sync
    _, write = install(monkeypatch, write=AsyncMock(side_effect=PromError("Unknown", status="unknown")))
    assert asyncio.run(worker.process_one())
    assert client.put(base + "/prom/connection", json={"prom_api_token": TOKEN + "-new-shop"}).status_code == 200
    url = root + "/stock-sync/" + target["id"] + "/retry"
    assert client.post(url, json={"disable_after_review": True}).status_code == 409
    result = client.post(url, json={"disable_after_review": True, "acknowledge_unknown": True})
    assert result.status_code == 200 and result.json()["enabled"] is False
    assert not asyncio.run(worker.process_one())
    write.assert_awaited_once()
    result = client.put(root + "/variants/" + variant["id"] + "/stock-sync/prom", json={"remote_id": "456", "enabled": True})
    assert result.status_code == 200 and result.json()["acknowledged_quantity"] is None


def test_get_backoff_is_persisted_and_inventory_changes_do_not_bypass_it(sync, monkeypatch):
    client, factory, _, _, root, warehouse, variant, _, target = sync
    install(monkeypatch, read=AsyncMock(side_effect=PromError("Unavailable", http_status=503, retryable=True)))
    for number, minimum in enumerate((300, 600, 900, 300), 1):
        assert asyncio.run(worker.process_one())
        with factory() as db:
            row = db.get(StockSyncTarget, target["id"])
            assert row.attempts == number
            delay = (utc(row.next_attempt_at) - datetime.now(UTC)).total_seconds()
            assert minimum - 3 <= delay <= minimum + 30
            deadline = utc(row.next_attempt_at)
            assert row.status == ("waiting" if number <= 3 else "error")
        adjustment(client, root, warehouse, variant, 1)
        with factory() as db:
            assert utc(db.get(StockSyncTarget, target["id"]).next_attempt_at) == deadline
        due(factory, target["id"])


def test_long_retry_after_pauses_shared_channel_and_requires_manual_ack(sync, monkeypatch):
    client, factory, _, _, root, _, _, _, target = sync
    install(monkeypatch, read=AsyncMock(side_effect=PromError("Long provider cooldown", http_status=429, retry_after=86401, retryable=True)))
    assert asyncio.run(worker.process_one())
    with factory() as db:
        row = db.get(StockSyncTarget, target["id"])
        assert row.status == "error" and db.get(PromStockGate, row.credential_hash).paused
    due(factory, target["id"])
    url = root + "/stock-sync/" + target["id"] + "/retry"
    assert client.post(url, json={}).status_code == 409
    assert client.post(url, json={"acknowledge_rate_limit": True}).status_code == 200


def test_expired_read_lease_requeues_but_send_lease_becomes_unknown(sync):
    _, factory, _, _, _, _, _, _, target = sync
    claim = worker.claim_one()
    assert claim
    with factory() as db:
        db.get(StockSyncTarget, target["id"]).claimed_until = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert worker.recover_expired()
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).status == "queued"
    due(factory, target["id"])
    claim = worker.claim_one()
    assert worker.prepare_send(claim, remote()) == 5
    with factory() as db:
        db.get(StockSyncTarget, target["id"]).claimed_until = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert worker.recover_expired()
    assert not worker.recover_expired()
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).status == "unknown"


def test_token_rotation_is_blocked_in_flight_and_never_redirects_old_intent(sync):
    client, factory, _, base, _, _, _, _, target = sync
    assert worker.claim_one()
    assert client.put(base + "/prom/connection", json={"prom_api_token": TOKEN + "-rotated"}).status_code == 409
    with factory() as db:
        db.get(StockSyncTarget, target["id"]).claimed_until = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert worker.recover_expired()
    assert client.put(base + "/prom/connection", json={"prom_api_token": TOKEN + "-rotated"}).status_code == 200
    due(factory, target["id"])
    assert worker.claim_one() is None
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).status == "paused"


@pytest.mark.parametrize("revoke", ["lockdown", "role"])
def test_lockdown_or_role_revocation_after_get_stops_post(sync, monkeypatch, revoke):
    _, factory, identity, _, _, _, _, _, target = sync
    async def read(*args):
        with factory() as db:
            if revoke == "lockdown":
                db.get(Workspace, identity["workspaces"][0]["id"]).security_locked_at = datetime.now(UTC).replace(tzinfo=None)
            else:
                member = db.scalar(select(Membership).where(Membership.workspace_id == identity["workspaces"][0]["id"], Membership.user_id == identity["user"]["id"]))
                member.role = "worker"
            db.commit()
        return remote()
    _, write = install(monkeypatch, read=read)
    assert asyncio.run(worker.process_one())
    write.assert_not_awaited()
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).status == "paused"


def test_identical_remote_state_needs_no_post(sync, monkeypatch):
    _, factory, _, _, _, _, _, _, target = sync
    _, write = install(monkeypatch, read=AsyncMock(return_value=remote(5)))
    assert asyncio.run(worker.process_one())
    write.assert_not_awaited()
    with factory() as db:
        assert db.get(StockSyncTarget, target["id"]).acknowledged_quantity == 5


def test_shared_credential_gate_serializes_independent_workspaces(sync):
    client, factory, _, _, _, _, _, _, target = sync
    identity = register_user(client, factory, "second-stock-shop@example.com")
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    card = post(client, base + "/products", product("SECOND-SKU"))
    family = post(client, base + "/inventory/families", {"base_name": "Second"})
    variant = post(client, base + "/inventory/families/" + family["id"] + "/variants", {"card_id": card["id"]})
    assert client.post(base + "/products/review", json={"card_ids": [card["id"]], "versions": {card["id"]: 1}}).status_code == 200
    assert client.put(base + "/prom/connection", json={"prom_api_token": TOKEN}).status_code == 200
    assert client.put(base + "/inventory/variants/" + variant["id"] + "/stock-sync/prom", json={"enabled": True, "remote_id": "456", "acknowledge_zero": True}).status_code == 200
    barrier = Barrier(2)
    def claim(index):
        barrier.wait(timeout=10)
        return worker.claim_one()
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(claim, range(2)))
    assert sum(value is not None for value in results) == 1
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(PromStockGate)) == 1


@pytest.mark.parametrize("quantity", [-1, True, "1", 9223372036854775808])
def test_stock_mapper_rejects_invalid_quantity(quantity):
    with pytest.raises(PromError):
        stock_payload("123", quantity)


@pytest.mark.parametrize("changes", [{"sku": "wrong"}, {"is_variation": True}, {"is_variation": None}, {"id": True}, {"variation_base_id": 1}])
def test_remote_mapping_rejects_ambiguous_products(changes):
    with pytest.raises(PromError):
        validate_remote(remote(**changes), "123", "POLO-RED-XL")


def test_documented_prom_stock_payload_and_secret_redaction(monkeypatch):
    original = httpx.AsyncClient
    sent = []
    reject = False
    def handler(request):
        if request.method == "GET":
            return httpx.Response(200, json={"product": remote()})
        sent.append(json.loads(request.content))
        if reject:
            return httpx.Response(200, json={"processed_ids": [], "errors": {"123": "Invalid " + TOKEN}})
        return httpx.Response(200, json={"processed_ids": [123], "errors": {}})
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(handler), **kwargs))
    async def run():
        integration = PromStockIntegration(TOKEN)
        await integration.read("123", "POLO-RED-XL")
        await integration.write("123", 0)
    asyncio.run(run())
    assert sent == [[{"id": 123, "quantity_in_stock": 0, "in_stock": False, "presence": "not_available"}]]
    reject = True
    with pytest.raises(PromError) as failure:
        asyncio.run(PromStockIntegration(TOKEN).write("123", 0))
    assert TOKEN not in failure.value.message and "[REDACTED]" in failure.value.message


def test_xml_prefers_active_inventory_over_stale_product_attributes(sync):
    client, factory, _, _, root, warehouse, variant, card, _ = sync
    with factory() as db:
        value = db.get(Card, card["id"])
        value.attributes = {"stock_quantity": 999, "in_stock": True}
        value.image_urls = ["https://images.example.com/test.jpg"]
        value.category = "Test"
        feed = XmlFeed(workspace_id=value.workspace_id, destination="generic", currency="UAH", token_hash="test", token_encrypted="test")
        db.add(feed)
        db.commit()
        fid = feed.id
    for quantity in (2, 3):
        post(client, root + "/reservations", reservation(warehouse, variant, order="xml-" + str(quantity), quantity=quantity))
        with factory() as db:
            feed = db.get(XmlFeed, fid)
            body, _, _ = feed_builder.build(db, db.get(Workspace, feed.workspace_id), feed, "test", datetime.now(UTC).replace(tzinfo=None))
            offer = fromstring(gzip.decompress(body)).find("./shop/offers/offer")
            assert offer.findtext("stock_quantity") == ("3" if quantity == 2 else "0")
            assert offer.get("available") == ("true" if quantity == 2 else "false")
