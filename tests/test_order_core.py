"""Order Core tests: idempotency, race-condition safety, packer price masking."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import func as sql_func, select

from app.models.inventory import StockReservation
from app.models.orders import ExternalOrderLink, Order, OutboxEvent
from app.models.saas import Membership, User, Workspace
from app.schemas.orders import OrderCreate, OrderLineIn
from app.services.order_service import OrderService
from test_inventory import inventory as inv_fixture, adjustment, post, patch
from test_saas import environment, product, register_user


@pytest.fixture
def order_env(inv_fixture):
    client, factory, identity, base, root, warehouse, variant, card = inv_fixture
    wid = identity["workspaces"][0]["id"]
    orders_root = "/api/v1/workspaces/" + wid + "/orders"
    return client, factory, identity, base, root, orders_root, warehouse, variant, card


def make_order_payload(variant_id, warehouse_id, external_order_id="EXT-001", channel="prom", request_key="order-req-000001", qty=1):
    return {
        "channel": channel,
        "external_order_id": external_order_id,
        "warehouse_id": warehouse_id,
        "customer_name": "Іван Петренко",
        "customer_phone": "+380501234567",
        "delivery_provider": "nova_poshta",
        "total_amount": "150.00",
        "request_key": request_key,
        "lines": [
            {
                "variant_id": variant_id,
                "sku": "POLO-RED-XL",
                "quantity": qty,
                "unit_price": "150.00",
                "cost_price_snapshot": "90.00",
            }
        ],
    }


def test_ingest_external_order_is_idempotent_no_duplicate_stock_reserve(order_env):
    """Повторний вебхук того ж замовлення не дублює Order і не списує залишок двічі."""
    client, factory, identity, base, root, orders_root, warehouse, variant, card = order_env
    adjustment(client, root, warehouse, variant, 5)

    payload = make_order_payload(variant["id"], warehouse["id"])
    first = post(client, orders_root + "/ingest", payload)
    assert first["status"] == "new"
    internal_number = first["internal_number"]
    order_id = first["id"]

    second = post(client, orders_root + "/ingest", payload)
    assert second["internal_number"] == internal_number
    assert second["id"] == order_id

    result = client.get(root + "/variants/" + variant["id"] + "/stock").json()
    assert result["total_reserved"] == 1, result
    assert result["total_available"] == 4

    with factory() as db:
        links = db.scalars(
            select(ExternalOrderLink).where(
                ExternalOrderLink.workspace_id == identity["workspaces"][0]["id"],
                ExternalOrderLink.channel == "prom",
                ExternalOrderLink.external_order_id == "EXT-001",
            )
        ).all()
        assert len(links) == 1

        orders = db.scalars(select(Order).where(Order.workspace_id == identity["workspaces"][0]["id"])).all()
        assert len(orders) == 1


def test_concurrent_last_unit_orders_from_two_channels(order_env):
    """Дві одночасові спроби купити останню одиницю з Prom та Rozetka — лише одна успішна."""
    client, factory, identity, base, root, orders_root, warehouse, variant, card = order_env
    adjustment(client, root, warehouse, variant, 1)

    gate = Barrier(2)

    def buy(args):
        channel, ext_id, rkey = args
        with factory() as db:
            workspace = db.get(Workspace, identity["workspaces"][0]["id"])
            user = db.get(User, identity["user"]["id"])
            gate.wait(timeout=10)
            try:
                order = OrderService(db, workspace, user).ingest_external_order(
                    OrderCreate(
                        channel=channel,
                        external_order_id=ext_id,
                        warehouse_id=warehouse["id"],
                        customer_name="Тест",
                        customer_phone="+380500000000",
                        request_key=rkey,
                        lines=[
                            OrderLineIn(
                                variant_id=variant["id"],
                                sku="X",
                                quantity=1,
                                unit_price="100.00",
                                cost_price_snapshot="60.00",
                            )
                        ],
                    )
                )
                db.commit()
                return 200, order.id
            except Exception as exc:
                db.rollback()
                return getattr(exc, "status_code", 500), None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(buy, [("prom", "EXT-PROM-1", "req-prom-0000001"), ("rozetka", "EXT-ROZ-1", "req-rozetka-0000001")])
        )

    codes = sorted(r[0] for r in results)
    assert codes == [200, 409], codes

    result = client.get(root + "/variants/" + variant["id"] + "/stock").json()
    assert result["total_reserved"] == 1
    assert result["total_available"] == 0

    with factory() as db:
        assert db.scalar(select(sql_func.count()).select_from(StockReservation)) == 1


def test_packer_order_view_hides_cost_price_and_total(order_env):
    """Пакувальник не бачить cost_price_snapshot ani total_amount."""
    client, factory, identity, base, root, orders_root, warehouse, variant, card = order_env
    adjustment(client, root, warehouse, variant, 5)

    payload = make_order_payload(variant["id"], warehouse["id"])
    order = post(client, orders_root + "/ingest", payload)
    order_id = order["id"]

    packer = register_user(client, factory, "packer@example.com")
    wid = identity["workspaces"][0]["id"]
    with factory() as db:
        db.add(Membership(workspace_id=wid, user_id=packer["user"]["id"], role="packer"))
        db.commit()

    packer_root = "/api/v1/workspaces/" + wid + "/orders/packer"
    response = client.get(packer_root)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["total"] >= 1
    item = data["items"][0]
    assert item["total_amount"] is None, item

    detail = client.get(packer_root + "/" + order_id)
    assert detail.status_code == 200, detail.text
    pdata = detail.json()
    for line in pdata["lines"]:
        assert "cost_price_snapshot" not in line, line
    assert "total_amount" not in pdata, pdata

    register_user(client, factory, identity["user"]["email"])
    owner_detail = client.get(orders_root + "/" + order_id)
    assert owner_detail.status_code == 200, owner_detail.text
    odata = owner_detail.json()
    assert odata["total_amount"] == "150.00"
    assert odata["lines"][0]["cost_price_snapshot"] == "90.00"


def test_order_status_transition_releases_stock(order_env):
    """Скасування замовлення в статусі packing звільняє резерв на складі."""
    client, factory, identity, base, root, orders_root, warehouse, variant, card = order_env
    adjustment(client, root, warehouse, variant, 3)

    payload = make_order_payload(variant["id"], warehouse["id"], qty=2)
    order = post(client, orders_root + "/ingest", payload)
    order_id = order["id"]

    patch(client, orders_root + "/" + order_id + "/status", {"status": "confirmed"})
    patch(client, orders_root + "/" + order_id + "/status", {"status": "packing"})

    result = client.get(root + "/variants/" + variant["id"] + "/stock").json()
    assert result["total_reserved"] == 2
    assert result["total_available"] == 1

    cancelled = patch(client, orders_root + "/" + order_id + "/status", {"status": "cancelled"})
    assert cancelled["status"] == "cancelled"

    result = client.get(root + "/variants/" + variant["id"] + "/stock").json()
    assert result["total_reserved"] == 0
    assert result["total_available"] == 3


def test_order_outbox_event_created_on_ingest(order_env):
    """При створенні замовлення з\'являється подія в OutboxEvent."""
    client, factory, identity, base, root, orders_root, warehouse, variant, card = order_env
    adjustment(client, root, warehouse, variant, 5)

    payload = make_order_payload(variant["id"], warehouse["id"])
    post(client, orders_root + "/ingest", payload)

    with factory() as db:
        events = db.scalars(
            select(OutboxEvent).where(OutboxEvent.workspace_id == identity["workspaces"][0]["id"])
        ).all()
        assert len(events) >= 1
        stock_events = [e for e in events if e.event_type == "stock.changed"]
        assert len(stock_events) == 1
        assert stock_events[0].status == "pending"
        assert stock_events[0].payload["order_id"] is not None