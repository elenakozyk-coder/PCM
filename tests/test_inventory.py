from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier
from uuid import uuid4

from fastapi import HTTPException
import pytest
from sqlalchemy import delete, event, func, select, update
from sqlalchemy.exc import IntegrityError

from app.models.enterprise import AuditLog
from app.models.inventory import ProductVariant, StockBalance, StockLedger, StockReservation, Warehouse
from app.models.saas import Card, Membership, Workspace
from app.schemas.inventory import ReservationCreate
from app.services.inventory import InventoryService, expire_reservations
from test_saas import environment, product, register_user


def post(client, url, payload):
    response = client.post(url, json=payload)
    assert response.status_code in {200, 201}, response.text
    return response.json()


def patch(client, url, payload):
    response = client.patch(url, json=payload)
    assert response.status_code in {200, 201}, response.text
    return response.json()


@pytest.fixture
def inventory(environment):
    client, factory = environment
    engine = factory.kw['bind']
    if engine.dialect.name == "sqlite":
        # Exercise composite tenant FKs just as the actual SQLite server does.
        def configure(connection, record, proxy):
            connection.execute("PRAGMA foreign_keys=ON")
            connection.execute("PRAGMA busy_timeout=5000")
        event.listen(engine, "checkout", configure)
    identity = register_user(client, factory, "inventory@example.com")
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    card = post(client, base + "/products", product("POLO-RED-XL"))
    root = base + "/inventory"
    family = post(client, root + "/families", {"base_name": "Поло", "brand": "PCM"})
    warehouse = post(client, root + "/warehouses", {"name": "Київ", "location": "Основний склад"})
    variant = post(client, root + "/families/" + family["id"] + "/variants", {"card_id": card["id"], "color": "Червоний", "size": "XL"})
    return client, factory, identity, base, root, warehouse, variant, card


def adjustment(client, root, warehouse, variant, quantity, key=None):
    return post(client, root + "/adjustments", {"warehouse_id": warehouse["id"], "variant_id": variant["id"], "quantity_delta": quantity,
        "request_key": key or uuid4().hex, "notes": "Інвентаризація"})


def reservation(warehouse, variant, order="order-1", **changes):
    return {"warehouse_id": warehouse["id"], "variant_id": variant["id"], "order_id": order, "quantity": 1, **changes}


def balance(client, root, variant):
    response = client.get(root + "/variants/" + variant["id"] + "/stock")
    assert response.status_code == 200, response.text
    return response.json()


def test_multiple_variants_warehouses_and_catalogue_remain_one_source(inventory):
    client, factory, identity, base, root, warehouse, variant, card = inventory
    warehouse2 = post(client, root + "/warehouses", {"name": "Львів"})
    card2 = post(client, base + "/products", product("POLO-BLUE-M", price="900.50"))
    variant2 = post(client, root + "/families/" + variant["family_id"] + "/variants", {"card_id": card2["id"], "color": "Синій", "size": "M"})
    adjustment(client, root, warehouse, variant, 3)
    adjustment(client, root, warehouse2, variant, 2)
    adjustment(client, root, warehouse2, variant2, 7)
    result = balance(client, root, variant)
    assert (result["total_available"], result["total_reserved"], result["total_on_hand"]) == (5, 0, 5)
    assert len(result["balances"]) == 2
    assert balance(client, root, variant2)["total_available"] == 7
    updated = client.put(base + "/products/" + card2["id"], json={**product("POLO-BLUE-M", price="1100.25"), "version": card2["version"]})
    assert updated.status_code == 200
    assert balance(client, root, variant2)["price"] == "1100.25"
    assert client.get(root + "/variants?limit=1").json()["total"] == 2
    assert client.get(root + "/families").json()["total"] == 1
    with factory() as db:
        assert db.get(Workspace, identity["workspaces"][0]["id"]).product_count == 2
    assert client.delete(base + "/products/" + card["id"]).status_code == 409
    assert client.get(base + "/products").json()["total"] == 2


def test_adjustments_are_idempotent_and_never_overwrite_reserved_stock(inventory):
    client, factory, _, _, root, warehouse, variant, _ = inventory
    first = adjustment(client, root, warehouse, variant, 5, "initial-stock-0001")
    assert adjustment(client, root, warehouse, variant, 5, "initial-stock-0001")["id"] == first["id"]
    payload = {"warehouse_id": warehouse["id"], "variant_id": variant["id"], "quantity_delta": 6, "request_key": "initial-stock-0001", "notes": "Інвентаризація"}
    assert client.post(root + "/adjustments", json=payload).status_code == 409
    post(client, root + "/reservations", reservation(warehouse, variant, quantity=4))
    adjustment(client, root, warehouse, variant, -1)
    payload["quantity_delta"], payload["request_key"] = -1, "negative-stock-0001"
    assert client.post(root + "/adjustments", json=payload).status_code == 409
    result = balance(client, root, variant)
    assert (result["total_available"], result["total_reserved"]) == (0, 4)
    entries = client.get(root + "/ledger").json()
    assert entries["total"] == 3
    assert sum(entry["available_delta"] for entry in entries["items"]) == 0
    assert sum(entry["reserved_delta"] for entry in entries["items"]) == 4


def test_reservation_retry_channel_scope_and_parameter_conflict(inventory):
    client, _, _, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 3)
    payload = reservation(warehouse, variant, source="prom")
    first = post(client, root + "/reservations", payload)
    assert post(client, root + "/reservations", payload)["id"] == first["id"]
    assert client.post(root + "/reservations", json={**payload, "quantity": 2}).status_code == 409
    second = post(client, root + "/reservations", {**payload, "source": "rozetka"})
    assert first["id"] != second["id"]
    third = post(client, root + "/reservations", {**payload, "order_line_id": "line-2"})
    assert third["id"] != first["id"]
    assert balance(client, root, variant)["total_reserved"] == 3
    cancelled = post(client, root + "/reservations/" + first["id"] + "/cancel", {})
    assert cancelled["status"] == "cancelled"
    assert post(client, root + "/reservations", payload)["status"] == "cancelled"
    assert balance(client, root, variant)["total_available"] == 1


def test_fulfillment_return_and_cancel_are_idempotent_state_transitions(inventory):
    client, _, _, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 2)
    row = post(client, root + "/reservations", reservation(warehouse, variant))
    url = root + "/reservations/" + row["id"]
    for _ in range(2):
        assert post(client, url + "/fulfill", {})["status"] == "fulfilled"
    assert client.post(url + "/cancel", json={}).status_code == 409
    assert balance(client, root, variant)["total_on_hand"] == 1
    for _ in range(2):
        assert post(client, url + "/return", {})["status"] == "returned"
    assert client.post(url + "/fulfill", json={}).status_code == 409
    result = balance(client, root, variant)
    assert (result["total_available"], result["total_reserved"], result["total_on_hand"]) == (2, 0, 2)
    assert client.get(root + "/ledger").json()["total"] == 4


def test_expired_reservations_cannot_ship_and_worker_releases_once(inventory):
    client, factory, identity, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    row = post(client, root + "/reservations", reservation(warehouse, variant))
    with factory() as db:
        db.get(StockReservation, row["id"]).expires_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert client.post(root + "/reservations/" + row["id"] + "/fulfill", json={}).status_code == 409
    # Lockdown freezes automatic actions too, retaining the durable expiry.
    with factory() as db:
        db.get(Workspace, identity["workspaces"][0]["id"]).security_locked_at = datetime.now(UTC).replace(tzinfo=None)
        db.commit()
    assert expire_reservations(factory) == 0
    with factory() as db:
        db.get(Workspace, identity["workspaces"][0]["id"]).security_locked_at = None
        db.commit()
    assert expire_reservations(factory) == 1
    assert expire_reservations(factory) == 0
    assert post(client, root + "/reservations/" + row["id"] + "/cancel", {})["status"] == "expired"
    assert balance(client, root, variant)["total_available"] == 1
    assert client.get(root + "/ledger").json()["total"] == 3


@pytest.mark.parametrize("changes", [{"quantity": True}, {"quantity": "1"}, {"quantity": 0}, {"quantity": -1}, {"quantity": 1_000_000_001}, {"hold_seconds": 0}, {"source": "../prom"}, {"workspace_id": "forged"}])
def test_reservations_reject_invalid_inputs(inventory, changes):
    client, _, _, _, root, warehouse, variant, _ = inventory
    assert client.post(root + "/reservations", json=reservation(warehouse, variant, **changes)).status_code == 422


def test_tenant_isolation_api_and_composite_database_constraints(inventory):
    client, factory, _, _, root, warehouse, variant, card = inventory
    other = register_user(client, factory, "foreign-inventory@example.com")
    other_wid = other["workspaces"][0]["id"]
    other_root = "/api/v1/workspaces/" + other_wid + "/inventory"
    assert client.get(root + "/warehouses").status_code == 404
    assert client.get(other_root + "/variants/" + variant["id"] + "/stock").status_code == 404
    assert client.post(other_root + "/reservations", json=reservation(warehouse, variant)).status_code == 404
    family = post(client, other_root + "/families", {"base_name": "Other"})
    assert client.post(other_root + "/families/" + family["id"] + "/variants", json={"card_id": card["id"]}).status_code == 404
    with factory() as db:
        db.add(StockBalance(workspace_id=other_wid, warehouse_id=warehouse["id"], variant_id=variant["id"], available_quantity=1, reserved_quantity=0))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()


def test_worker_read_only_manager_stock_write_and_boss_warehouse_management(inventory):
    client, factory, identity, _, root, warehouse, variant, _ = inventory
    worker = register_user(client, factory, "stock-worker@example.com")
    wid = identity["workspaces"][0]["id"]
    with factory() as db:
        db.add(Membership(workspace_id=wid, user_id=worker["user"]["id"], role="worker"))
        db.commit()
    assert client.get(root + "/warehouses").status_code == 200
    assert client.post(root + "/reservations", json=reservation(warehouse, variant)).status_code == 403
    with factory() as db:
        member = db.scalar(select(Membership).where(Membership.workspace_id == wid, Membership.user_id == worker["user"]["id"]))
        member.role = "manager"
        db.commit()
    adjustment(client, root, warehouse, variant, 1)
    assert client.post(root + "/warehouses", json={"name": "Denied"}).status_code == 403
    assert post(client, root + "/reservations", reservation(warehouse, variant))["status"] == "active"

    # Recheck after acquiring the write lock, not only when FastAPI dependencies ran.
    from app.models.saas import User
    with factory() as db:
        service = InventoryService(db, db.get(Workspace, wid), db.get(User, worker["user"]["id"]))
        member = db.scalar(select(Membership).where(Membership.workspace_id == wid, Membership.user_id == worker["user"]["id"]))
        member.role = "worker"
        db.commit()
        with pytest.raises(HTTPException) as denied:
            service.reserve_stock_atomic(ReservationCreate(**reservation(warehouse, variant, order="after-demotion")))
        assert denied.value.status_code == 403
        db.rollback()


def test_inactive_warehouse_and_stock_bounds(inventory):
    client, _, _, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    row = post(client, root + "/reservations", reservation(warehouse, variant))
    url = root + "/warehouses/" + warehouse["id"]
    assert client.patch(url, json={"is_active": False}).status_code == 409
    post(client, root + "/reservations/" + row["id"] + "/cancel", {})
    assert client.patch(url, json={"is_active": False}).status_code == 200
    assert balance(client, root, variant)["sellable_available"] == 0
    assert client.post(root + "/reservations", json=reservation(warehouse, variant, order="new")).status_code == 409
    assert client.patch(url, json={"is_active": True}).status_code == 200
    payload = {"warehouse_id": warehouse["id"], "variant_id": variant["id"], "quantity_delta": 1_000_000_000, "request_key": uuid4().hex, "notes": "Overflow"}
    assert client.post(root + "/adjustments", json=payload).status_code == 409
    assert balance(client, root, variant)["total_on_hand"] == 1


def test_ledger_is_append_only_and_failed_ledger_rolls_back_entire_reservation(inventory, monkeypatch):
    client, factory, identity, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    with factory() as db:
        entry = db.scalar(select(StockLedger))
        entry.notes = "forged"
        with pytest.raises(RuntimeError, match="append-only"):
            db.flush()
        db.rollback()
        for statement in (delete(StockLedger), update(StockLedger).values(notes="forged")):
            with pytest.raises(RuntimeError, match="append-only"):
                db.execute(statement)
        count_before = db.scalar(select(func.count()).select_from(AuditLog))
        workspace = db.get(Workspace, identity["workspaces"][0]["id"])
        service = InventoryService(db, workspace)
        def unavailable(*args, **kwargs):
            raise RuntimeError("Simulated ledger write failure")
        monkeypatch.setattr(service, "ledger", unavailable)
        with pytest.raises(RuntimeError, match="Simulated"):
            service.reserve_stock_atomic(ReservationCreate(**reservation(warehouse, variant)))
        db.rollback()
        assert db.scalar(select(func.count()).select_from(StockReservation)) == 0
        assert db.scalar(select(func.count()).select_from(AuditLog)) == count_before
    assert balance(client, root, variant)["total_available"] == 1


@pytest.mark.parametrize("same_order", [False, True])
def test_last_unit_concurrent_sessions_never_oversell_or_duplicate_receipt(inventory, same_order):
    client, factory, identity, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    gate = Barrier(2)
    def buy(index):
        with factory() as db:
            workspace = db.get(Workspace, identity["workspaces"][0]["id"])
            gate.wait(timeout=10)
            try:
                row = InventoryService(db, workspace).reserve_stock_atomic(ReservationCreate(**reservation(warehouse, variant, order="same" if same_order else str(index))))
                db.commit()
                return 200, row.id
            except HTTPException as error:
                db.rollback()
                return error.status_code, None
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(buy, range(2)))
    assert sorted(code for code, _ in results) == ([200, 200] if same_order else [200, 409])
    if same_order:
        assert results[0][1] == results[1][1]
    result = balance(client, root, variant)
    assert (result["total_available"], result["total_reserved"]) == (0, 1)
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(StockReservation)) == 1
        assert db.scalar(select(func.count()).select_from(StockLedger)) == 2


def test_concurrent_fulfill_cancel_and_expiry_have_one_terminal_effect(inventory):
    client, factory, identity, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    row = post(client, root + "/reservations", reservation(warehouse, variant))
    gate = Barrier(2)
    def finish(action):
        with factory() as db:
            workspace = db.get(Workspace, identity["workspaces"][0]["id"])
            gate.wait(timeout=10)
            try:
                result = InventoryService(db, workspace).transition(row["id"], action)
                db.commit()
                return 200, result.status
            except HTTPException as error:
                db.rollback()
                return error.status_code, None
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(finish, ["fulfill", "cancel"]))
    assert sorted(code for code, _ in results) == [200, 409]
    final = next(state for code, state in results if code == 200)
    status = balance(client, root, variant)
    assert status["total_reserved"] == 0
    assert status["total_available"] == (1 if final == "cancelled" else 0)
    assert client.get(root + "/ledger").json()["total"] == 3


def test_competing_expiry_workers_do_not_release_twice(inventory):
    client, factory, _, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    row = post(client, root + "/reservations", reservation(warehouse, variant))
    with factory() as db:
        db.get(StockReservation, row["id"]).expires_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    gate = Barrier(2)
    def run(index):
        gate.wait(timeout=10)
        return expire_reservations(factory)
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sum(pool.map(run, range(2))) == 1
    assert balance(client, root, variant)["total_available"] == 1
    assert client.get(root + "/ledger").json()["total"] == 3


def test_whole_guest_workspace_expiry_cleans_inventory_without_orphans(inventory):
    from app.models.saas import User
    from app.services import queue
    client, factory, identity, _, root, warehouse, variant, _ = inventory
    adjustment(client, root, warehouse, variant, 1)
    post(client, root + "/reservations", reservation(warehouse, variant))
    wid = identity["workspaces"][0]["id"]
    with factory() as db:
        user = db.get(User, identity["user"]["id"])
        user.is_guest, user.expires_at = True, datetime.now(UTC).replace(tzinfo=None) - timedelta(days=2)
        db.commit()
    queue.cleanup_expired()
    with factory() as db:
        assert db.get(Workspace, wid) is None
        for model in (StockLedger, StockReservation, StockBalance, ProductVariant, Warehouse):
            assert db.scalar(select(func.count()).select_from(model).where(model.workspace_id == wid)) == 0


def test_inventory_ui_projection_aggregates_filters_and_enriches_history(inventory):
    client, _, _, _, root, warehouse, variant, _ = inventory
    other = post(client, root + "/warehouses", {"name": "Inactive store"})
    adjustment(client, root, warehouse, variant, 3)
    adjustment(client, root, other, variant, 5)
    assert client.patch(root + "/warehouses/" + other["id"], json={"is_active": False}).status_code == 200
    post(client, root + "/reservations", reservation(warehouse, variant, order="UI-ORDER-42"))
    response = client.get(root + "/variants", params={"q": "POLO-RED"}).json()
    assert response["total"] == 1
    row = response["items"][0]
    assert row["family_name"] == "Поло"
    assert (row["total_available"], row["total_reserved"], row["total_on_hand"], row["sellable_available"]) == (7, 1, 8, 2)
    filtered = client.get(root + "/variants", params={"warehouse_id": other["id"]}).json()["items"][0]
    assert (filtered["total_available"], filtered["total_reserved"], filtered["sellable_available"]) == (5, 0, 0)
    assert client.get(root + "/variants", params={"q": "%"}).json()["total"] == 0
    assert client.get(root + "/variants", params={"warehouse_id": "f" * 32}).status_code == 404
    assert client.get(root + "/families", params={"q": "Поло"}).json()["total"] == 1
    rows = client.get(root + "/reservations", params={"q": "UI-ORDER-42", "warehouse_id": warehouse["id"]}).json()
    assert rows["total"] == 1 and rows["items"][0]["warehouse_name"] == "Київ" and rows["items"][0]["sku"] == variant["sku"]
    assert client.get(root + "/reservations", params={"warehouse_id": other["id"]}).json()["total"] == 0
    ledger = client.get(root + "/ledger", params={"q": "UI-ORDER-42"}).json()
    assert ledger["total"] == 1 and ledger["items"][0]["order_id"] == "UI-ORDER-42"
    assert ledger["items"][0]["warehouse_name"] == "Київ"
    assert client.get(root + "/ledger", params={"warehouse_id": other["id"]}).json()["total"] == 1
