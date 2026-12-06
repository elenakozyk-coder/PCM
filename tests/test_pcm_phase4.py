import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
import gzip
from urllib.parse import urlsplit
from unittest.mock import AsyncMock
from xml.etree.ElementTree import fromstring

from fastapi import HTTPException
import httpx
from pydantic import SecretStr
import pytest
from sqlalchemy import event, select

from app.config import settings
from app.models.omnichannel import PromImport, XmlFeed, XmlFeedImage
from app.models.saas import Card, Membership, SyncLog, User, Workspace
from app.services import feed_builder, feed_cache, feed_worker, prom_credentials, prom_import_queue
from app.services.prom_import_mapping import map_product
from app.services.prom_integration import PromError, PromIntegration
from test_generation import photo
from test_saas import environment, login, product, register_user


def remote(identifier=100, sku=None, **changes):
    return {"id": identifier, "sku": sku or "SKU-" + str(identifier), "name": "Товар із Prom", "description": "<p>Перший абзац.</p><p>Другий абзац.</p>",
        "price": 99.5, "currency": "UAH", "category": {"caption": "Одяг"}, "main_image": "https://example.com/item.jpg", "images": [],
        "in_stock": True, "quantity_in_stock": 5, "status": "on_display", **changes}


def account(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid
    assert client.put(base + "/prom/connection", json={"prom_api_token": "phase4-test-private-token"}).status_code == 200
    monkeypatch.setattr(settings, "run_workers", True)  # Workers were disabled at fixture startup.
    return client, factory, identity, base


def due(factory, identifier):
    with factory() as db:
        db.get(PromImport, identifier).next_attempt = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()


def create_import(client, base):
    response = client.post(base + "/prom/imports", json={"request_key": "phase4-stable-import-key"})
    assert response.status_code == 202, response.text
    return response.json()


def test_public_prom_pagination_request_contract(monkeypatch):
    calls = []
    def handler(request):
        calls.append(request)
        assert request.url.path == "/api/v1/products/list" and request.url.params["last_id"] == "100"
        assert request.headers["Authorization"] == "Bearer hidden-token"
        return httpx.Response(200, json={"products": [remote(99)]})
    original = httpx.AsyncClient
    monkeypatch.setattr("app.services.prom_integration.httpx.AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(handler)))
    assert asyncio.run(PromIntegration("hidden-token").product_page("100"))["products"][0]["id"] == 99
    assert len(calls) == 1


@pytest.mark.parametrize("rows", [[{"id": True}], [{"id": -1}], [remote(), remote()], [remote()] * 101])
def test_malformed_prom_pages_are_rejected(monkeypatch, rows):
    monkeypatch.setattr(PromIntegration, "request", AsyncMock(return_value={"products": rows}))
    with pytest.raises(PromError): asyncio.run(PromIntegration("hidden").product_page())


def test_mapping_preserves_uk_ru_html_stock_and_visible_truncation():
    value, warnings = map_product(remote(name="A" * 90, sku="00001", keywords="one, two, one", name_multilang={"uk": "Українська", "ru": "Русский"}, description_multilang={"uk": '<p onclick="bad()">Опис</p>', "ru": "<p>Описание</p>"}))
    assert value["sku"] == "00001" and len(value["title"]) == 60 and warnings
    assert value["attributes"]["prom_original_name"] == "A" * 90
    assert value["attributes"]["stock_quantity"] == 5 and value["marketplaces"] == {"prom": True}
    assert value["translations"]["ru"]["title"] == "Русский" and "onclick" not in value["translations"]["uk"]["description"]
    assert value["seo_tags"] == ["one", "two"]


def test_import_pagination_idempotence_existing_and_trash_preserved(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    existing = client.post(base + "/products", json=product("EXIST", title="Моя локальна назва")).json()
    trashed = client.post(base + "/products", json=product("TRASH")).json()
    client.delete(base + "/products/" + trashed["id"])
    job = create_import(client, base)
    assert create_import(client, base)["id"] == job["id"]
    provider = AsyncMock(side_effect=[{"products": [remote(105, "EXIST"), remote(104, "NEW"), remote(103, "TRASH")]}, {"products": [remote(103, "TRASH"), remote(101, "NEXT")]}, {"products": [remote(101, "NEXT")]}])
    monkeypatch.setattr(PromIntegration, "product_page", provider)
    for _ in range(3):
        due(factory, job["id"]); assert asyncio.run(prom_import_queue.process_one())
    status = client.get(base + "/prom/imports/" + job["id"]).json()
    assert status["status"] == "completed" and status["created"] == status["skipped"] == 2
    assert provider.call_args_list[1].args == ("103",)
    assert client.get(base + "/products/" + existing["id"]).json()["title"] == "Моя локальна назва"
    with factory() as db:
        card = db.scalar(select(Card).where(Card.workspace_id == identity["workspaces"][0]["id"], Card.sku == "NEW"))
        assert card.status == "draft" and card.prom_product_id == "104"
        assert db.get(Workspace, card.workspace_id).product_count == 3


def test_import_quota_partial_cursor_resume(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    from app.services.plans import PLANS
    monkeypatch.setitem(PLANS, "LITE", {**PLANS["LITE"], "sku_limit": 1})
    provider = AsyncMock(return_value={"products": [remote(10, "FIRST"), remote(9, "SECOND")]})
    monkeypatch.setattr(PromIntegration, "product_page", provider)
    job = create_import(client, base)
    assert asyncio.run(prom_import_queue.process_one())
    status = client.get(base + "/prom/imports/" + job["id"]).json()
    assert status["status"] == "failed" and status["created"] == 1
    monkeypatch.setitem(PLANS, "LITE", {**PLANS["LITE"], "sku_limit": 3})
    assert client.post(base + "/prom/imports/" + job["id"] + "/resume").status_code == 200
    assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/prom/imports/" + job["id"]).json()["created"] == 2


def test_rate_limit_persisted_wait_and_cancel_lease(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    job = create_import(client, base)
    provider = AsyncMock(side_effect=PromError("Prom: ліміт", http_status=429, retry_after=75))
    monkeypatch.setattr(PromIntegration, "product_page", provider)
    assert asyncio.run(prom_import_queue.process_one())
    assert not asyncio.run(prom_import_queue.process_one())
    status = client.get(base + "/prom/imports/" + job["id"]).json()
    assert status["status"] == "waiting" and provider.await_count == 1
    assert client.post(base + "/prom/imports/" + job["id"] + "/cancel").json()["status"] == "cancelled"
    assert not asyncio.run(prom_import_queue.process_one())


def test_inflight_cancel_and_lockdown_do_not_write_or_repeat(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    wid = identity["workspaces"][0]["id"]; job = create_import(client, base)
    async def response(*args):
        with factory() as db:
            db.get(Workspace, wid).security_locked_at = datetime.now(UTC).replace(tzinfo=None); db.commit()
        return {"products": [remote()]}
    provider = AsyncMock(side_effect=response); monkeypatch.setattr(PromIntegration, "product_page", provider)
    assert asyncio.run(prom_import_queue.process_one())
    with factory() as db:
        assert db.get(PromImport, job["id"]).pending_page
        assert db.scalar(select(Card.id).where(Card.workspace_id == wid)) is None
        db.get(Workspace, wid).security_locked_at = None; db.commit()
    assert asyncio.run(prom_import_queue.process_one()) and provider.await_count == 1
    assert client.get(base + "/prom/imports/" + job["id"]).json()["created"] == 1


def test_invalid_row_logs_and_credential_rotation(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    job = create_import(client, base)
    monkeypatch.setattr(PromIntegration, "product_page", AsyncMock(return_value={"products": [remote(30, price="not-a-price"), remote(29)]}))
    assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/prom/imports/" + job["id"]).json()["errors"] == 1
    client.put(base + "/prom/connection", json={"prom_api_token": "new-token"})
    due(factory, job["id"]); assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/prom/imports/" + job["id"]).json()["status"] == "failed"
    assert client.post(base + "/prom/imports/" + job["id"] + "/resume").status_code == 409
    assert "phase4-test-private-token" not in client.get(base + "/logs").text


def feed_setup(environment, monkeypatch, private=False, destination="prom"):
    client, factory, identity, base = account(environment, monkeypatch)
    images = ["https://example.com/item.jpg"]
    if private:
        image = client.post(base + "/assets", files={"file": ("item.png", photo(), "image/png")}).json()
        images = [image["url"]]
    card = client.post(base + "/products", json=product(image_urls=images, category="Одяг & аксесуари", marketplaces={destination: True}, attributes={"brand": "Vendor", "in_stock": True, "stock_quantity": 2})).json()
    assert client.post(base + "/products/confirm", json={"card_ids": [card["id"]]}).status_code == 200
    response = client.post(base + "/feeds", json={"destination": destination})
    assert response.status_code == 201, response.text
    return client, factory, identity, base, card, response.json()


def test_feed_snapshot_only_once_per_hour_and_safe_xml(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch)
    path = urlsplit(feed["url"]).path
    assert client.get(path).status_code == 503
    build = feed_builder.build; calls = []
    def counted(*args): calls.append(True); return build(*args)
    monkeypatch.setattr(feed_builder, "build", counted)
    assert feed_worker.process_one()
    response = client.get(path)
    assert response.status_code == 200
    root = fromstring(response.content)
    assert root.find("shop/offers/offer/name").text == card["title"]
    assert root.find("shop/categories/category").text == "Одяг & аксесуари"
    assert root.find("shop/offers/offer").get("available") == "true"
    for _ in range(4): assert client.get(path).status_code == 200
    assert not feed_worker.process_one() and len(calls) == 1
    assert client.get(path, headers={"If-None-Match": response.headers["etag"]}).status_code == 304
    assert client.head(path).status_code == 200
    # A lost cache does not change the persisted generation deadline.
    assert client.get(path).headers["etag"] == response.headers["etag"] and not feed_worker.process_one()


def test_rotating_revokes_old_xml_and_private_images_immediately(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch, private=True)
    assert feed_worker.process_one()
    path = urlsplit(feed["url"]).path
    xml = fromstring(client.get(path).content)
    picture = urlsplit(xml.find("shop/offers/offer/picture").text).path
    assert client.get(picture).status_code == 200
    rotated = client.post(base + "/feeds/" + feed["id"] + "/rotate").json()
    assert rotated["url"] != feed["url"] and not rotated["ready"]
    assert client.get(path).status_code == client.get(picture).status_code == 404
    assert client.get(urlsplit(rotated["url"]).path).status_code == 503
    assert not feed_worker.process_one()  # Rotation never forces a second build.
    with factory() as db:
        row = db.get(XmlFeed, feed["id"]); row.next_refresh_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1); db.commit()
    assert feed_worker.process_one()
    assert client.get(urlsplit(rotated["url"]).path).status_code == 200


def test_feed_filters_drafts_currency_photos_vendor_and_unknown_stock(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch, destination="rozetka")
    for sku, changes in [("DRAFT", {}), ("CURRENCY", {"currency": "EUR"}), ("PHOTO", {"image_urls": []}), ("BRAND", {"attributes": {}})]:
        created = client.post(base + "/products", json=product(sku, **{"category": "Category", "image_urls": ["https://example.com/p.jpg"], "marketplaces": {"rozetka": True}, "attributes": {"brand": "Vendor"}, **changes})).json()
        if sku != "DRAFT": client.post(base + "/products/confirm", json={"card_ids": [created["id"]]})
    assert feed_worker.process_one()
    status = client.get(base + "/feeds").json()["items"][0]
    assert status["summary"]["included"] == 1 and status["summary"]["excluded"] == 4
    assert len(status["summary"]["reasons"]) == 4


def test_redis_hit_and_failure_preserve_durable_snapshot(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch)
    class Cache:
        def __init__(self): self.values = {}; self.ttl = None
        def ping(self): return True
        def get(self, key): return self.values.get(key)
        def set(self, key, value, ex): self.values[key] = value; self.ttl = ex
    cache = Cache(); monkeypatch.setattr(feed_cache, "client", lambda: cache)
    assert feed_worker.process_one() and cache.ttl == 3600
    assert client.get(base + "/feeds").json()["cache"] == "redis"
    path = urlsplit(feed["url"]).path
    statements = []
    def capture(connection, cursor, statement, params, context, many): statements.append(statement)
    event.listen(factory.kw["bind"], "before_cursor_execute", capture)
    first = client.get(path)
    event.remove(factory.kw["bind"], "before_cursor_execute", capture)
    assert not any("body_gzip" in statement for statement in statements)
    cache.values.clear()
    assert client.get(path).content == first.content and cache.values
    import redis
    monkeypatch.setattr(feed_cache, "client", lambda: (_ for _ in ()).throw(redis.ConnectionError("offline")))
    assert client.get(path).content == first.content and not feed_worker.process_one()


def test_lockdown_and_disabled_feeds_block_public_reads(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch)
    feed_worker.process_one(); path = urlsplit(feed["url"]).path
    with factory() as db:
        db.get(Workspace, identity["workspaces"][0]["id"]).security_locked_at = datetime.now(UTC).replace(tzinfo=None); db.commit()
    assert client.get(path).status_code == 423 and not feed_worker.process_one()
    with factory() as db:
        db.get(Workspace, identity["workspaces"][0]["id"]).security_locked_at = None; db.commit()
    assert client.patch(base + "/feeds/" + feed["id"], json={"enabled": False, "currency": "UAH"}).status_code == 200
    assert client.get(path).status_code == 404


def test_guest_and_foreign_workspace_restrictions(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    feed = client.post(base + "/feeds", json={"destination": "prom"}).json()
    guest = login(client); other = "/api/v1/workspaces/" + guest["workspaces"][0]["id"]
    assert client.get(base + "/feeds").status_code == 404
    assert client.post(other + "/feeds", json={"destination": "prom"}).status_code == 403
    assert client.post(other + "/prom/imports", json={"request_key": "guest-forbidden-request"}).status_code == 403


def test_inflight_cancel_discards_page_and_api_failures_are_logged(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    job = create_import(client, base)
    async def cancelled(*args):
        assert client.post(base + "/prom/imports/" + job["id"] + "/cancel").status_code == 200
        return {"products": [remote()]}
    monkeypatch.setattr(PromIntegration, "product_page", AsyncMock(side_effect=cancelled))
    assert asyncio.run(prom_import_queue.process_one())
    assert client.get(base + "/products").json()["total"] == 0
    assert client.post(base + "/prom/imports/" + job["id"] + "/resume").status_code == 200
    monkeypatch.setattr(PromIntegration, "product_page", AsyncMock(side_effect=PromError("Prom: API-токен недійсний", http_status=401)))
    assert asyncio.run(prom_import_queue.process_one())
    status = client.get(base + "/prom/imports/" + job["id"]).json()
    assert status["status"] == "failed" and status["message"] == "Prom: API-токен недійсний"
    assert client.get(base + "/logs").json()[0]["message"] == "Prom: API-токен недійсний"


def test_two_workers_cannot_build_same_feed_twice(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch)
    calls = []; build = feed_builder.build
    def counted(*args): calls.append(True); return build(*args)
    monkeypatch.setattr(feed_builder, "build", counted)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: feed_worker.process_one(), range(2)))
    assert len(calls) == 1


def test_edited_products_wait_for_hourly_snapshot(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch)
    assert feed_worker.process_one()
    path = urlsplit(feed["url"]).path; before = client.get(path)
    current = client.get(base + "/products/" + card["id"]).json()
    change = product(price="120.00", category=current["category"], image_urls=current["image_urls"], marketplaces={"prom": True}, version=current["version"])
    assert client.put(base + "/products/" + card["id"], json=change).status_code == 200
    client.post(base + "/products/confirm", json={"card_ids": [card["id"]]})
    assert not feed_worker.process_one() and client.get(path).headers["etag"] == before.headers["etag"]
    class Later(datetime):
        @classmethod
        def utcnow(cls): return datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1, seconds=1)
    monkeypatch.setattr(feed_worker, "datetime", Later)
    assert feed_worker.process_one()
    after = client.get(path)
    assert after.headers["etag"] != before.headers["etag"]
    assert fromstring(after.content).find("shop/offers/offer/price").text == "120.00"


def test_worker_role_cannot_import_or_publish_feed(environment, monkeypatch):
    client, factory, identity, base = account(environment, monkeypatch)
    second = register_user(client, factory, "worker-phase4@example.com")
    with factory() as db:
        db.add(Membership(workspace_id=identity["workspaces"][0]["id"], user_id=second["user"]["id"], role="worker")); db.commit()
    assert client.get(base + "/feeds").status_code == 403
    assert client.post(base + "/prom/imports", json={"request_key": "worker-forbidden-0001"}).status_code == 403


@pytest.mark.parametrize("encoded", [False, True])
def test_feed_capability_redacted_from_access_logs(encoded):
    import logging
    from app.services.feed_access_logs import FeedAccessFilter
    secret = "%61" * 43 if encoded else "a" * 43
    record = logging.LogRecord("uvicorn.access", 20, "file", 1, "%s %s %s %s %s", ("127.0.0.1", "GET", "/public/feeds/" + "b" * 32 + "/" + secret + ".xml", "1.1", 200), None)
    assert FeedAccessFilter().filter(record)
    assert secret not in record.getMessage() and "[REDACTED]" in record.getMessage()


def test_unknown_stock_and_zero_quantity_never_publish_false_availability(environment, monkeypatch):
    client, factory, identity, base, card, feed = feed_setup(environment, monkeypatch)
    with factory() as db:
        record = db.get(Card, card["id"]); record.attributes = {"in_stock": True, "stock_quantity": 0}; db.commit()
    assert feed_worker.process_one()
    xml = fromstring(client.get(urlsplit(feed["url"]).path).content)
    assert xml.find("shop/offers/offer").get("available") == "false"

