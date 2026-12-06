import asyncio
from io import BytesIO
import json

import httpx
from openpyxl import load_workbook
import pytest
from sqlalchemy import select

from app.models.saas import Card, Connection, ExportRun, Membership, SyncLog, User, Workspace
from app.services import prom_integration
from app.services.prom_integration import PromError, PromIntegration, build_marketplace_payload
from app.services.security import cipher
from test_saas import environment, login, product, register_user

TOKEN = "test-prom-secret-never-real"
_AsyncClient = httpx.AsyncClient


def transport(monkeypatch, handler):
    monkeypatch.setattr(prom_integration.httpx, "AsyncClient", lambda **kwargs: _AsyncClient(transport=httpx.MockTransport(handler), **kwargs))


@pytest.fixture(autouse=True)
def block_unmocked_network(monkeypatch):
    def blocked(request):
        raise AssertionError("Unexpected external request in a unit test")
    transport(monkeypatch, blocked)


def setup(client, factory, count=1):
    identity = register_user(client, factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    assert client.put(base + "/prom/connection", json={"prom_api_token": TOKEN}).status_code == 200
    cards = [client.post(base + "/products", json=product("SKU-" + str(index), height_cm=None, barcode="")).json() for index in range(count)]
    client.post(base + "/products/confirm", json={"card_ids": [card["id"] for card in cards]})
    return base, cards


def remote(identifier=123, sku="SKU-0", currency="UAH"):
    return {"product": {"id": identifier, "sku": sku, "currency": currency}}


def test_token_is_encrypted_workspace_scoped_and_never_returned(environment):
    client, factory = environment
    base, cards = setup(client, factory)
    metadata = client.get(base + "/prom/connection")
    assert metadata.status_code == 200 and metadata.json()["configured"]
    assert TOKEN not in metadata.text and "encrypted" not in metadata.text
    with factory() as db:
        workspace = db.get(Workspace, cards[0]["workspace_id"])
        assert workspace.prom_api_token_encrypted != TOKEN
        assert cipher().decrypt(workspace.prom_api_token_encrypted.encode()).decode() == TOKEN
        connection = db.scalar(select(Connection).where(Connection.workspace_id == workspace.id))
        assert connection.secret is None
        db.get(Card, cards[0]["id"]).prom_product_id = "123"
        db.commit()
    client.put(base + "/prom/connection", json={"prom_api_token": "rotated-safe-token"})
    with factory() as db:
        assert db.get(Card, cards[0]["id"]).prom_product_id is None
    assert client.get(base + "/connections").json()["items"][0]["configured"]
    client.post("/api/v1/auth/logout")
    login(client)
    assert client.get(base + "/prom/connection").status_code == 404


def test_partial_json_sync_logs_exact_per_sku_results_and_does_not_repeat(environment, monkeypatch):
    client, factory = environment
    base, cards = setup(client, factory, count=2)
    requests = []
    def handler(request):
        requests.append(request)
        assert request.headers["authorization"] == "Bearer " + TOKEN
        if request.method == "GET":
            sku = request.url.path.rsplit("/", 1)[-1]
            return httpx.Response(200, json=remote(123 if sku == "SKU-0" else 124, sku))
        body = json.loads(request.content)
        assert set(body[0]) == {"id", "name", "description", "price"}
        assert request.url.path == "/api/v1/products/edit"
        return httpx.Response(200, json={"processed_ids": [123], "errors": {}} if body[0]["id"] == 123 else {"processed_ids": [], "errors": {"124": "Неприпустима ціна для цього товару"}})
    transport(monkeypatch, handler)
    payload = {"card_ids": [card["id"] for card in cards], "request_key": "direct-operation-001"}
    response = client.post(base + "/prom/sync", json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "partial"
    statuses = {item["sku"]: item["status"] for item in response.json()["items"]}
    assert statuses == {"SKU-0": "success", "SKU-1": "error"}
    assert client.post(base + "/prom/sync", json=payload).json() == response.json()
    assert len(requests) == 4
    assert client.get(base + "/prom/sync/direct-operation-001").json() == response.json()
    with factory() as db:
        events = list(db.scalars(select(SyncLog).where(SyncLog.destination == "prom_api")))
        assert len(events) == 2
        assert next(event for event in events if event.status == "error").message == "Неприпустима ціна для цього товару"
        assert db.get(Card, cards[0]["id"]).prom_product_id == "123"
    report = client.get(base + "/logs/export/xlsx?destination=prom_api")
    workbook = load_workbook(BytesIO(report.content))
    rows = {workbook.active.cell(row, 1).value: row for row in range(2, 4)}
    assert workbook.active.cell(rows["SKU-0"], 1).fill.fgColor.rgb.endswith("DCFCE7")
    assert workbook.active.cell(rows["SKU-1"], 1).fill.fgColor.rgb.endswith("FEE2E2")
    assert "Неприпустима ціна для цього товару" in workbook.active.cell(rows["SKU-1"], 8).value
    workbook.close()


@pytest.mark.parametrize("code", [400, 401, 403, 404, 422, 429, 500])
def test_prom_http_errors_are_clear_redacted_and_preserve_pim_session(environment, monkeypatch, code):
    client, factory = environment
    base, cards = setup(client, factory)
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(code, headers={"Retry-After": "12"}, json={"error": "Exact API failure: " + TOKEN})
    transport(monkeypatch, handler)
    response = client.post(base + "/prom/sync", json={"card_ids": [cards[0]["id"]], "request_key": "http-error-operation"})
    assert response.status_code == 200
    item = response.json()["items"][0]
    assert item["status"] == "error" and item["http_status"] == code
    assert item["message"] == "Exact API failure: [REDACTED]" and TOKEN not in response.text
    assert len(calls) == 1 and client.get("/api/v1/auth/me").status_code == 200
    if code == 429:
        assert item["retry_after"] == 12


@pytest.mark.parametrize("kind", ["timeout", "bad_json", "server_error", "missing_receipt", "redirect"])
def test_uncertain_write_never_becomes_success_or_an_automatic_retry(environment, monkeypatch, kind):
    client, factory = environment
    base, cards = setup(client, factory)
    writes = []
    def handler(request):
        if request.method == "GET":
            return httpx.Response(200, json=remote())
        writes.append(request)
        if kind == "timeout":
            raise httpx.ReadTimeout("private network error", request=request)
        if kind == "bad_json":
            return httpx.Response(200, text="not json")
        if kind == "server_error":
            return httpx.Response(503, json={"error": "Upstream failure"})
        if kind == "redirect":
            return httpx.Response(302, headers={"Location": "https://evil.example"})
        return httpx.Response(200, json={"processed_ids": [], "errors": {}})
    transport(monkeypatch, handler)
    payload = {"card_ids": [cards[0]["id"]], "request_key": "uncertain-operation"}
    result = client.post(base + "/prom/sync", json=payload).json()
    assert result["status"] == "unknown" and result["items"][0]["status"] == "unknown"
    assert client.post(base + "/prom/sync", json=payload).json() == result
    assert len(writes) == 1


@pytest.mark.parametrize("changes", [{"sku": "different"}, {"currency": "USD"}, {"id": True}])
def test_wrong_remote_identity_or_currency_blocks_the_write(environment, monkeypatch, changes):
    client, factory = environment
    base, cards = setup(client, factory)
    methods = []
    def handler(request):
        methods.append(request.method)
        return httpx.Response(200, json={"product": {**remote()["product"], **changes}})
    transport(monkeypatch, handler)
    result = client.post(base + "/prom/sync", json={"card_ids": [cards[0]["id"]], "request_key": "identity-validation"})
    assert result.json()["status"] == "error" and methods == ["GET"]


def test_explicit_binding_and_private_images_are_not_sent_to_prom(environment, monkeypatch):
    client, factory = environment
    base, cards = setup(client, factory)
    requests = []
    def handler(request):
        requests.append(request)
        return httpx.Response(200, json=remote() if request.method == "GET" else {"processed_ids": [123], "errors": {}})
    transport(monkeypatch, handler)
    response = client.post(base + "/prom/sync", json={"card_ids": [cards[0]["id"]], "request_key": "explicit-id-binding", "prom_ids": {cards[0]["id"]: "123"}})
    assert response.json()["status"] == "success"
    assert requests[0].url.path == "/api/v1/products/123"
    assert b"image" not in requests[1].content and b"sku" not in requests[1].content


def test_guest_unconfirmed_cross_workspace_and_invalid_bindings_are_rejected(environment):
    client, factory = environment
    guest = login(client)
    guest_base = "/api/v1/workspaces/" + guest["workspaces"][0]["id"]
    assert client.put(guest_base + "/prom/connection", json={"prom_api_token": TOKEN}).status_code == 403
    assert client.post(guest_base + "/prom/sync", json={"card_ids": ["x"], "request_key": "guest-should-not-send"}).status_code == 403
    client.post("/api/v1/auth/logout")
    base, cards = setup(client, factory)
    version = client.get(base + "/products").json()["items"][0]["version"]
    assert client.put(base + "/products/" + cards[0]["id"], json={**product("SKU-0"), "version": version}).status_code == 200
    assert client.post(base + "/prom/sync", json={"card_ids": [cards[0]["id"]], "request_key": "draft-should-not-send"}).status_code == 409
    assert client.post(base + "/prom/sync", json={"card_ids": [cards[0]["id"]], "request_key": "bad-binding-request", "prom_ids": {cards[0]["id"]: "https://evil.example"}}).status_code == 422
    for invalid in ("has spaces", "line\nbreak", ""):
        assert client.put(base + "/prom/connection", json={"prom_api_token": invalid}).status_code == 422


@pytest.mark.parametrize("price", [None, "0", "-1", "NaN"])
def test_invalid_price_is_not_mapped(price):
    with pytest.raises(PromError):
        build_marketplace_payload({"price": price, "title": "Товар"}, "1")


def test_only_owner_can_replace_credentials_and_foreign_products_stay_private(environment):
    client, factory = environment
    base, cards = setup(client, factory)
    workspace_id = cards[0]["workspace_id"]
    client.post("/api/v1/auth/logout")
    other = register_user(client, factory, "member@example.com")
    other_base = "/api/v1/workspaces/" + other["workspaces"][0]["id"]
    assert client.post(other_base + "/prom/preview", json={"card_ids": [cards[0]["id"]]}).status_code == 404
    with factory() as db:
        db.add(Membership(workspace_id=workspace_id, user_id=other["user"]["id"], role="manager"))
        db.commit()
    assert client.get(base + "/prom/connection").json()["can_manage"] is False
    assert client.put(base + "/prom/connection", json={"prom_api_token": "forbidden-rotation"}).status_code == 403


def test_check_connection_is_read_only_and_returns_no_secret(environment, monkeypatch):
    client, factory = environment
    base, _ = setup(client, factory)
    requests = []
    def handler(request):
        requests.append(request)
        return httpx.Response(200, json={"products": []})
    transport(monkeypatch, handler)
    response = client.post(base + "/prom/connection/test")
    assert response.status_code == 200 and TOKEN not in response.text
    assert len(requests) == 1 and requests[0].method == "GET"


def test_sync_refreshes_credentials_loaded_before_concurrent_rotation(environment, monkeypatch):
    from app.routers.prom import sync
    from app.schemas.prom import PromSyncInput
    client, factory = environment
    _, cards = setup(client, factory)
    rotated = "new-account-token-for-test"
    requests = []
    def handler(request):
        requests.append(request)
        assert request.headers["authorization"] == "Bearer " + rotated
        return httpx.Response(200, json=remote() if request.method == "GET" else {"processed_ids": [123], "errors": {}})
    transport(monkeypatch, handler)
    with factory() as stale:
        workspace = stale.get(Workspace, cards[0]["workspace_id"])
        user = stale.get(User, workspace.owner_id)
        with factory() as other:
            other.get(Workspace, workspace.id).prom_api_token_encrypted = cipher().encrypt(rotated.encode()).decode()
            other.commit()
        result = asyncio.run(sync(PromSyncInput(card_ids=[cards[0]["id"]], request_key="rotated-token-operation"), workspace=workspace, user=user, db=stale))
        assert result["status"] == "success" and len(requests) == 2


def test_token_save_compares_current_credentials_before_preserving_bindings(environment):
    from app.services.prom_credentials import save_token
    client, factory = environment
    _, cards = setup(client, factory)
    with factory() as stale:
        workspace = stale.get(Workspace, cards[0]["workspace_id"])
        with factory() as other:
            other.get(Workspace, workspace.id).prom_api_token_encrypted = cipher().encrypt(b"other-account-token").decode()
            other.get(Card, cards[0]["id"]).prom_product_id = "999"
            other.commit()
        save_token(stale, workspace, TOKEN)
        stale.commit()
    with factory() as db:
        assert db.get(Card, cards[0]["id"]).prom_product_id is None


def test_existing_encrypted_prom_token_is_migrated_without_plaintext(tmp_path, monkeypatch):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text
    from app.config import PROJECT_ROOT, settings
    path = tmp_path / "old-schema.db"
    monkeypatch.setattr(settings, "database_url", "sqlite:///" + path.as_posix())
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    command.upgrade(config, "20261016_01")
    ciphertext = cipher().encrypt(TOKEN.encode()).decode()
    engine = create_engine(settings.database_url)
    with engine.begin() as db:
        db.execute(text("INSERT INTO saas_users (id,name,is_guest,onboarded,created_at) VALUES ('u','Owner',0,1,CURRENT_TIMESTAMP)"))
        db.execute(text("INSERT INTO saas_workspaces (id,name,account_type,plan,mcp_enabled,product_count,owner_id,created_at) VALUES ('w','Workspace','FOP','LITE',0,0,'u',CURRENT_TIMESTAMP)"))
        db.execute(text("INSERT INTO saas_connections (id,workspace_id,destination,config,secret) VALUES ('c','w','prom','{}',:ciphertext)"), {"ciphertext": ciphertext})
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    with engine.connect() as db:
        assert db.execute(text("SELECT prom_api_token_encrypted FROM saas_workspaces WHERE id='w'")).scalar_one() == ciphertext
        assert db.execute(text("SELECT secret FROM saas_connections WHERE id='c'")).scalar_one() is None
    engine.dispose()
