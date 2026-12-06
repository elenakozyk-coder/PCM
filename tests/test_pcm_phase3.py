import asyncio
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import UTC, datetime, timedelta
import json
from unittest.mock import AsyncMock

from fastapi import HTTPException
import httpx
from pydantic import SecretStr
import pytest
from sqlalchemy import func, select
from tenacity import wait_none

from app.config import settings
from app.models.ai_economy import AiAction, ProductAsset, TicketPackRequest, TicketPeriod, TicketReservation, TicketWallet
from app.models.saas import Card, User, Workspace
from app.schemas.magic import EditorDraft
from app.services import magic_queue, product_assets, tickets, queue
from app.services.ai import gemini
from test_generation import photo
from test_saas import environment, login, product, register_user


VISION = {"outcome": "product", "product": {"title": "Біла футболка", "category": "Одяг", "attributes": [{"key": "Колір", "value": "Білий"}],
    "translations": {"uk": {"title": "Біла футболка", "description": "<p>Зручна футболка.</p><p>Для щоденних образів.</p>"}, "ru": {"title": "Белая футболка", "description": "<p>Удобная футболка.</p><p>Для повседневных образов.</p>"}},
    "seo_tags": ["футболка", "білий"], "price_estimate": "499.00", "warnings": []}}


def native(value):
    return {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "```json\n" + json.dumps(value, ensure_ascii=False) + "\n```"}]}}]}


def ready(monkeypatch):
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test-private-gemini-key"))
    monkeypatch.setattr(settings, "run_workers", True)


def setup_action(environment, monkeypatch, key="phase3-request-key-0001"):
    client, factory = environment
    identity = register_user(client, factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    asset = client.post(base + "/assets", files={"file": ("item.png", photo(), "image/png")})
    assert asset.status_code == 201, asset.text
    ready(monkeypatch)
    payload = {"request_key": key, "asset_id": asset.json()["id"], "draft": {"sku": "", "title": "", "image_urls": [asset.json()["url"]]}}
    response = client.post(base + "/ai/actions", json=payload)
    assert response.status_code == 202, response.text
    return client, factory, identity, base, payload, response.json()


@pytest.mark.parametrize("plan,quota", [("LITE", 100), ("STANDARD", 500), ("PRO", 1000)])
def test_plan_balances_and_free_manual_edit(environment, monkeypatch, plan, quota):
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    with factory() as db:
        ws = db.get(Workspace, wid); ws.plan = plan
        start, end = tickets.window()
        db.add(TicketPeriod(workspace_id=wid, starts_at=start, ends_at=end, used=quota))
        db.commit()
    base = "/api/v1/workspaces/" + wid
    status = client.get(base + "/ai/tickets").json()
    assert status["monthly_limit"] == quota and status["remaining"] == 0
    assert client.post(base + "/products", json=product()).status_code == 200


def test_settlements_idempotence_month_boundary_and_no_autoflush_loss(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    wid, uid = identity["workspaces"][0]["id"], identity["user"]["id"]
    with factory(autoflush=False) as db:
        ws, user = db.get(Workspace, wid), db.get(User, uid)
        first = tickets.reserve(db, ws, user, "one")
        assert tickets.reserve(db, ws, user, "one").id == first.id
        second = tickets.reserve(db, ws, user, "two")
        tickets.settle(db, first.id, success=True)
        tickets.settle(db, first.id, success=False)
        tickets.settle(db, second.id, success=False)
        db.commit()
        assert tickets.balance(db, ws, user)["monthly_used"] == 1
        assert tickets.balance(db, ws, user)["monthly_reserved"] == 0
        held = tickets.reserve(db, ws, user, "old-month"); db.commit()
        original = tickets.window
        monkeypatch.setattr(tickets, "window", lambda now=None: original(datetime(2030, 12, 3)))
        assert tickets.balance(db, ws, user)["remaining"] == 100
        tickets.settle(db, held.id, success=True); db.commit()
        assert tickets.balance(db, ws, user)["monthly_used"] == 0
        assert tickets.window()[1] == datetime(2031, 1, 1)


def test_last_ticket_concurrent_shared_balance(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    wid, uid = identity["workspaces"][0]["id"], identity["user"]["id"]
    monkeypatch.setattr(settings, "ai_tickets_lite", 1)
    def reserve(number):
        with factory(autoflush=False) as db:
            try:
                result = tickets.reserve(db, db.get(Workspace, wid), db.get(User, uid), "parallel-" + str(number))
                db.commit(); return result.id
            except HTTPException as error:
                db.rollback(); assert error.status_code == 429; return None
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(reserve, range(4)))
    assert sum(value is not None for value in results) == 1
    with factory() as db:
        assert db.scalar(select(TicketPeriod.reserved)) == 1


def test_pack_orders_do_not_grant_until_trusted_settlement(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    wid, uid = identity["workspaces"][0]["id"], identity["user"]["id"]
    base = "/api/v1/workspaces/" + wid
    body = {"quantity": 100, "request_key": "same-pack-request-key"}
    order = client.post(base + "/ai/ticket-pack-requests", json=body)
    assert order.status_code == 201 and order.json()["status"] == "pending_checkout"
    assert client.post(base + "/ai/ticket-pack-requests", json=body).json()["id"] == order.json()["id"]
    assert client.get(base + "/ai/tickets").json()["pack_remaining"] == 0
    assert client.post(base + "/ai/ticket-pack-requests", json={**body, "quantity": 500}).status_code == 409
    monkeypatch.setattr(settings, "ai_tickets_lite", 0)
    with factory(autoflush=False) as db:
        tickets.fulfill_pack(db, order.json()["id"], "verified-payment-1"); db.commit()
        tickets.fulfill_pack(db, order.json()["id"], "verified-payment-1"); db.commit()
        ws, user = db.get(Workspace, wid), db.get(User, uid)
        held = [tickets.reserve(db, ws, user, f"pack-{i}") for i in range(3)]
        for item in held: tickets.settle(db, item.id, success=False)
        db.commit()
        assert db.get(TicketWallet, wid).available == 100
        assert db.get(TicketWallet, wid).reserved == 0


def test_gemini_strict_bilingual_mapping_and_preserved_fields(monkeypatch):
    ready(monkeypatch)
    provider = AsyncMock(return_value=native(VISION))
    monkeypatch.setattr(gemini, "request_gemini", provider)
    draft = EditorDraft(**product(price="25.00"), attributes={"size": 42}, marketplaces={"prom": True}, image_urls=["https://example.org/item.jpg"])
    result = asyncio.run(gemini.extract(b"jpeg", draft))
    data = result["product"]
    assert data["sku"] == draft.sku and data["price"] == "25.00" and data["marketplaces"] == {"prom": True}
    assert data["attributes"]["size"] == 42 and data["attributes"]["Колір"] == "Білий"
    assert data["translations"]["ru"]["title"] == "Белая футболка" and data["description"].count("\n\n") == 1
    payload = provider.call_args.args[0]
    assert payload["systemInstruction"] == gemini.SYSTEM_PROMPT
    assert payload["contents"][0].parts[1].inline_data.data == b"jpeg"
    result = asyncio.run(gemini.extract(b"jpeg", EditorDraft()))
    assert result["product"]["price"] == "499.00" and any("оцінка" in value for value in result["warnings"])


@pytest.mark.parametrize("response,status", [
    ({"outcome": "out_of_domain", "product": None}, 422), ({"outcome": "unrecognized_product", "product": None}, 422),
    ({"outcome": "product", "product": None}, 502), ({"outcome": "product", "product": {**VISION["product"], "title": "a" * 61}}, 502),
    ({"outcome": "product", "product": {**VISION["product"], "price_estimate": True}}, 502),
    ({**VISION, "extra": "ignore?"}, 502),
])
def test_gemini_refuses_invalid_or_unrelated_results(monkeypatch, response, status):
    ready(monkeypatch)
    monkeypatch.setattr(gemini, "request_gemini", AsyncMock(return_value=native(response)))
    with pytest.raises(HTTPException) as error: asyncio.run(gemini.extract(b"jpeg", EditorDraft()))
    assert error.value.status_code == status


def test_gemini_http_auth_retry_and_secret_redaction(monkeypatch):
    ready(monkeypatch)
    calls = []
    def handler(request):
        calls.append(request)
        assert request.headers["x-goog-api-key"] == "test-private-gemini-key"
        assert "key=" not in str(request.url) and request.url.host == "generativelanguage.googleapis.com"
        return httpx.Response(429 if len(calls) < 3 else 200, json=native(VISION))
    from google import genai
    from google.genai import types
    def client(transport):
        return genai.Client(api_key=settings.gemini_api_key.get_secret_value(), vertexai=False,
            http_options=types.HttpOptions(api_version="v1beta", retry_options=types.HttpRetryOptions(attempts=1),
                httpx_async_client=httpx.AsyncClient(transport=httpx.MockTransport(transport)))).aio
    monkeypatch.setattr(gemini, "sdk_client", lambda: client(handler))
    function = gemini.request_gemini.retry_with(wait=wait_none())
    payload = {"systemInstruction": gemini.SYSTEM_PROMPT, "contents": "Recognize product"}
    assert asyncio.run(function(payload))["candidates"] and len(calls) == 3
    def denied(request): return httpx.Response(403, text="leaked-secret")
    monkeypatch.setattr(gemini, "sdk_client", lambda: client(denied))
    with pytest.raises(HTTPException) as error: asyncio.run(function(payload))
    assert "leaked-secret" not in str(error.value.detail)


def test_action_idempotence_manual_review_and_single_charge(environment, monkeypatch):
    client, factory, identity, base, payload, action = setup_action(environment, monkeypatch)
    assert client.post(base + "/ai/actions", json=payload).json()["id"] == action["id"]
    assert client.post(base + "/ai/actions", json={**payload, "draft": {**payload["draft"], "title": "Different"}}).status_code == 409
    assert client.get(base + "/ai/tickets").json()["monthly_reserved"] == 1
    provider = AsyncMock(return_value={"product": product(), "warnings": []})
    monkeypatch.setattr(gemini, "extract", provider)
    assert asyncio.run(magic_queue.process_one())
    completed = client.get(base + "/ai/actions/" + action["id"]).json()
    assert completed["status"] == "succeeded" and completed["result"]["product"]["sku"].startswith("AI-")
    assert client.get(base + "/products").json()["total"] == 0
    assert client.get(base + "/ai/tickets").json()["monthly_used"] == 1
    assert not asyncio.run(magic_queue.process_one()) and provider.await_count == 1
    assert client.post(base + "/products", json=completed["result"]["product"]).status_code == 200


@pytest.mark.parametrize("cancel", [False, True])
def test_failure_or_cancel_refunds_exactly_once(environment, monkeypatch, cancel):
    client, factory, identity, base, payload, action = setup_action(environment, monkeypatch)
    monkeypatch.setattr(gemini, "extract", AsyncMock(side_effect=HTTPException(422, "Не розпізнано")))
    if cancel:
        for _ in range(2): assert client.post(base + "/ai/actions/" + action["id"] + "/cancel").status_code == 200
        assert not asyncio.run(magic_queue.process_one())
    else: assert asyncio.run(magic_queue.process_one())
    balance = client.get(base + "/ai/tickets").json()
    assert balance["remaining"] == 100 and balance["monthly_reserved"] == balance["monthly_used"] == 0


def test_lockdown_stages_result_without_second_paid_call(environment, monkeypatch):
    client, factory, identity, base, payload, action = setup_action(environment, monkeypatch)
    wid = identity["workspaces"][0]["id"]
    async def provider(*args):
        with factory() as db:
            db.get(Workspace, wid).security_locked_at = datetime.now(UTC).replace(tzinfo=None); db.commit()
        return {"product": product(), "warnings": []}
    mock = AsyncMock(side_effect=provider); monkeypatch.setattr(gemini, "extract", mock)
    assert asyncio.run(magic_queue.process_one())
    with factory() as db:
        assert db.get(AiAction, action["id"]).status == "awaiting_unlock"
        assert db.scalar(select(TicketPeriod.reserved)) == 1
        db.get(Workspace, wid).security_locked_at = None; db.commit()
    assert asyncio.run(magic_queue.process_one())
    assert mock.await_count == 1 and client.get(base + "/ai/tickets").json()["monthly_used"] == 1


def test_stale_worker_refunds_without_redispatch(environment, monkeypatch):
    client, factory, identity, base, payload, action = setup_action(environment, monkeypatch)
    with factory() as db:
        row = db.get(AiAction, action["id"]); row.status = "processing"; row.claimed_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=6); db.commit()
    mock = AsyncMock(); monkeypatch.setattr(gemini, "extract", mock)
    assert asyncio.run(magic_queue.process_one()) and mock.await_count == 0
    assert client.get(base + "/ai/tickets").json()["monthly_reserved"] == 0


def test_missing_key_no_reservation_and_tenant_asset_isolation(environment, monkeypatch):
    client, factory = environment
    first = login(client); base = "/api/v1/workspaces/" + first["workspaces"][0]["id"]
    asset = client.post(base + "/assets", files={"file": ("x.png", photo(), "image/png")}).json()
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr(""))
    assert client.post(base + "/ai/actions", json={"request_key": "missing-key-000001", "draft": {}, "asset_id": asset["id"]}).status_code == 503
    assert client.get(base + "/ai/tickets").json()["monthly_reserved"] == 0
    second = login(client); other = "/api/v1/workspaces/" + second["workspaces"][0]["id"]
    assert client.get(other + "/assets/" + asset["id"]).status_code == 404
    assert client.post(other + "/products", json=product(image_urls=[asset["url"]])).status_code == 422
    assert client.post(other + "/assets", files={"file": ("bad.png", b"invalid", "image/png")}).status_code in {400, 422}


def test_all_documents_sanitized_and_private_photos_retained_in_trash(environment):
    client, factory = environment
    identity = login(client); wid = identity["workspaces"][0]["id"]; base = "/api/v1/workspaces/" + wid
    asset = client.post(base + "/assets", files={"file": ("a.png", photo(), "image/png")}).json()
    body = product(attributes={"nested": {"number": 2}, "bool": True}, seo_tags=["одяг", "одяг"], marketplaces={"prom": True}, image_urls=[asset["url"]], translations={"uk": {"title": "Назва", "description": '<p onclick="bad()"><strong>Опис</strong><a href="javascript:bad()">X</a><img src=x onerror=bad()></p>'}})
    created = client.post(base + "/products", json=body)
    assert created.status_code == 200, created.text
    card = created.json(); html = card["translations"]["uk"]["description"]
    assert "<strong>" in html and "onclick" not in html and "javascript" not in html and "<img" not in html
    assert card["attributes"]["bool"] is True and card["seo_tags"] == ["одяг"]
    assert client.get(base + "/products/" + card["id"]).json()["image_urls"] == [asset["url"]]
    assert client.delete(base + "/products/" + card["id"]).status_code == 200
    with factory() as db:
        row = db.get(ProductAsset, asset["id"]); row.created_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=35); db.commit()
        product_assets.cleanup_assets(db)
        assert db.get(ProductAsset, asset["id"]) is not None
    assert client.get(base + "/assets/" + asset["id"]).status_code == 200


def test_batch_ticket_reservation_cancel_refund_and_success(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory); base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    ready(monkeypatch)
    files = [("files", (f"{i}.png", photo(), "image/png")) for i in range(4)]
    result = client.post(base + "/batches", files=files)
    assert result.status_code in {200, 202}, result.text
    bid = result.json()["batch_id"]
    assert client.get(base + "/ai/tickets").json()["monthly_reserved"] == 4
    monkeypatch.setattr(queue, "generate_card", AsyncMock(return_value=EditorDraft(**product())))
    assert asyncio.run(queue.process_one())
    assert client.post(base + "/batches/" + bid + "/cancel").status_code == 200
    status = client.get(base + "/ai/tickets").json()
    assert status["monthly_used"] == 1 and status["monthly_reserved"] == 0 and status["remaining"] == 99

