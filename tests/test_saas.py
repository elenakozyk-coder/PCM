from datetime import UTC, datetime, timedelta
from io import BytesIO
import json
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from openpyxl import load_workbook
from PIL import Image
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.database.base import Base
from app.database.session import get_db
from app.main import app
from app.models.saas import AuthChallenge, Batch, Card, LoginSession, User, Workspace
from app.schemas.saas import CardInput
from app.services.saas_exports import HEADERS
from app.services import queue


@pytest.fixture
def environment(tmp_path, monkeypatch):
    from database_helpers import isolated_engine
    engine, cleanup = isolated_engine(tmp_path)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr("app.main.engine", engine)
    monkeypatch.setattr(settings, "run_workers", False)
    monkeypatch.setattr(settings, "billing_enabled", False)
    monkeypatch.setattr(settings, "enable_legacy_api", False)
    # Legacy test cases explicitly exercise Claude compatibility; production
    # defaults to Gemini and never implicitly falls back after a provider error.
    monkeypatch.setattr(settings, "ai_provider", "auto")
    monkeypatch.setattr("app.routers.ai.SessionLocal", factory)
    monkeypatch.setattr("app.services.queue.SessionLocal", factory)
    monkeypatch.setattr("app.routers.workspaces.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr("app.routers.ai.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr(queue, "PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr("app.services.product_assets.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr("app.routers.product_editor.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr("app.services.magic_queue.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr("app.services.magic_queue.SessionLocal", factory)
    monkeypatch.setattr("app.services.prom_import_queue.SessionLocal", factory)
    monkeypatch.setattr("app.services.feed_worker.SessionLocal", factory)
    monkeypatch.setattr("app.services.billing_worker.SessionLocal", factory)
    monkeypatch.setattr("app.services.feed_builder.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr("app.routers.omnichannel.PRIVATE_DIR", tmp_path / "images")
    monkeypatch.setattr(settings, "redis_url", __import__("pydantic").SecretStr(""))
    def database():
        with factory() as db:
            yield db
    app.dependency_overrides[get_db] = database
    with TestClient(app) as client:
        yield client, factory
    app.dependency_overrides.clear()
    cleanup()


def login(client, registered=False):
    data = client.post("/api/v1/auth/guest").json()
    assert "user" in data, data
    client.post("/api/v1/auth/onboarding/complete")
    return data


def product(sku="SKU-1", **changes):
    return {"sku": sku, "barcode":"4820000000001", "title": "Біла футболка", "description": "Опис товару.\n\nДругий абзац.", "price": "19.00", "currency": "UAH", "height_cm": "12.5", "width_cm":"5", "length_cm":"8", "weight_kg":"0.25", "notes": "Перевірено", **changes}


def register_user(client, factory, name="person@example.com"):
    from app.services.security import digest
    challenge_id = "c" * 64
    with factory() as db:
        db.add(AuthChallenge(id=challenge_id, kind="email", email=name, digest=digest(challenge_id + "123456"), payload={"workspace_name": "Команда", "account_type": "Company"}, expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(minutes=10)))
        db.commit()
    response = client.post("/api/v1/auth/email/verify", json={"challenge_id": challenge_id, "code": "123456"})
    assert response.status_code == 200, response.text
    client.post("/api/v1/auth/onboarding/complete")
    return response.json()


def test_auth_onboarding_isolation_and_logout(environment):
    client, factory = environment
    assert client.get("/api/v1/auth/me").status_code == 401
    first = client.post("/api/v1/auth/guest").json()
    base = "/api/v1/workspaces/" + first["workspaces"][0]["id"]
    assert client.get(base + "/products").status_code == 403
    assert client.post("/api/v1/auth/onboarding/complete").status_code == 200
    created = client.post(base + "/products", json=product())
    assert created.status_code == 200, created.text
    card_id = created.json()["id"]
    assert client.post("/api/v1/auth/logout").status_code == 200
    assert client.get(base + "/products").status_code == 401
    second = login(client)
    assert second["user"]["id"] != first["user"]["id"]
    assert client.get(base + "/products").status_code == 404
    second_base = "/api/v1/workspaces/" + second["workspaces"][0]["id"]
    assert client.put(second_base + "/products/" + card_id, json={**product(), "version": 1}).status_code == 404
    assert client.post(base + "/sync", json={"card_ids":[card_id], "destinations":["prom"], "request_key":"test-unique-operation"}).status_code == 404


def test_guest_limits_expiry_and_external_restrictions(environment, monkeypatch):
    client, factory = environment
    identity = login(client)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid
    monkeypatch.setattr(settings, "guest_sku_limit", 2)
    one = client.post(base + "/products", json=product("one")).json()
    assert client.post(base + "/products", json=product("two")).status_code == 200
    assert client.post(base + "/products", json=product("three")).status_code == 409
    assert client.delete(base + "/products/" + one["id"]).status_code == 200
    assert client.post(base + "/products", json=product("three")).status_code == 200
    assert client.put(base + "/subscription", json={"plan":"PRO","mcp_enabled":True}).status_code == 403
    assert client.post("/api/v1/workspaces", json={"workspace_name":"Other"}).status_code == 403
    assert client.put(base + "/connections", json={"destination":"prom","token":"secret"}).status_code == 403
    with factory() as db:
        user = db.get(User, identity["user"]["id"])
        user.expires_at = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
        db.commit()
    assert client.get("/api/v1/auth/me").status_code == 401


def test_edit_conflict_confirm_export_and_colored_logs(environment):
    client, _ = environment
    identity = login(client)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    card = client.post(base + "/products", json=product(title='=HYPERLINK("evil")')).json()
    selection = {"card_ids":[card["id"]]}
    assert client.post(base + "/export/xlsx", json=selection).status_code == 409
    updated = client.put(base + "/products/" + card["id"], json={**product(title='=HYPERLINK("evil")'), "version":card["version"]})
    assert updated.status_code == 200
    assert client.put(base + "/products/" + card["id"], json={**product(), "version":1}).status_code == 409
    assert client.post(base + "/products/confirm", json=selection).status_code == 200
    exported = client.post(base + "/export/xlsx", json=selection)
    assert exported.status_code == 200
    workbook = load_workbook(BytesIO(exported.content))
    assert [c.value for c in workbook.active[1]][:8] == HEADERS[:8]
    assert workbook.active["C2"].data_type == "s"
    workbook.close()
    logs = client.get(base + "/logs/export/xlsx")
    workbook = load_workbook(BytesIO(logs.content))
    assert workbook.active["A2"].fill.fgColor.rgb.endswith("DCFCE7")
    workbook.close()


def test_registered_plans_and_atomic_cap(environment):
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid
    assert client.put(base + "/subscription", json={"plan":"STANDARD","mcp_enabled":True}).status_code == 200
    with factory() as db:
        workspace = db.get(Workspace, wid)
        workspace.product_count = 12000
        db.commit()
    assert client.post(base + "/products", json=product()).status_code == 409
    assert client.put(base + "/subscription", json={"plan":"LITE"}).status_code == 409
    assert client.put(base + "/subscription", json={"plan":"PRO"}).status_code == 200
    assert client.post(base + "/products", json=product()).status_code == 200


def test_otp_attempts_and_no_plaintext_code(environment, monkeypatch):
    client, factory = environment
    monkeypatch.setattr(settings, "smtp_host", "mail.test")
    monkeypatch.setattr(settings, "smtp_from", "no-reply@example.com")
    sent = []
    monkeypatch.setattr("app.routers.auth.send_otp", lambda email, code: sent.append((email,code)))
    started = client.post("/api/v1/auth/email/start", json={"email":"Owner@example.com", "workspace_name":"Team", "account_type":"FOP"})
    assert started.status_code == 200, started.text
    assert "code" not in started.json()
    cid = started.json()["challenge_id"]
    with factory() as db:
        assert db.get(AuthChallenge,cid).digest != sent[0][1]
    wrong = "000000" if sent[0][1] != "000000" else "000001"
    assert client.post("/api/v1/auth/email/verify", json={"challenge_id":cid,"code":wrong}).status_code == 401
    assert client.post("/api/v1/auth/email/verify", json={"challenge_id":cid,"code":sent[0][1]}).status_code == 200
    assert client.post("/api/v1/auth/email/verify", json={"challenge_id":cid,"code":sent[0][1]}).status_code == 401


def test_csrf_unknown_workspace_and_error_shape(environment):
    client, _ = environment
    response = client.post("/api/v1/auth/guest", headers={"Origin":"https://evil.example"})
    assert response.status_code == 403
    assert set(response.json()) == {"status","code","message","severity"}
    response = client.post("/api/v1/auth/email/verify", json={"code":"invalid"})
    assert response.status_code == 422
    assert "code" in response.json() and "input" not in response.text
    assert client.get("/api/products").status_code == 404
    assert client.get("/api/v1/auth/google/callback?state=wrong&code=wrong").status_code == 401


def test_bulk_51_images_queue_sse_and_owned_images(environment, monkeypatch):
    monkeypatch.setattr(settings, "run_workers", True)
    import asyncio
    from pydantic import SecretStr
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid
    monkeypatch.setattr(settings, "anthropic_api_key", SecretStr("test-not-real"))
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test-gemini-key"))
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    output = BytesIO()
    Image.new("RGB", (20,20), "white").save(output, "PNG")
    files = [("files", (f"item-{i}.png", output.getvalue(), "image/png")) for i in range(51)]
    # Mock the generation provider functions used by ai router
    monkeypatch.setattr("app.routers.ai.validate_generation_request", lambda options: asyncio.sleep(0))
    monkeypatch.setattr("app.routers.ai.ensure_generation_provider", lambda: None)
    # Patch generation_provider.generate_card at the source, then reload queue to pick it up
    async def generated(image, options, sku):
        print(f"MOCK generate_card called with sku={sku}")
        await asyncio.sleep(0.002)
        try:
            result = CardInput(**product(sku))
            print(f"MOCK generate_card returning: {result}")
            return result
        except Exception as e:
            print(f"MOCK generate_card ERROR: {e}")
            raise
    import app.services.generation_provider as gen_provider
    monkeypatch.setattr(gen_provider, "generate_card", generated)
    # Reload queue module to pick up the patched generate_card
    import importlib
    import app.services.queue as queue_module
    importlib.reload(queue_module)
    # Re-apply patches for the reloaded module
    monkeypatch.setattr(queue_module, "SessionLocal", factory)
    # Get PRIVATE_DIR from ai router (patched in fixture)
    import app.routers.ai as ai_router
    monkeypatch.setattr(queue_module, "PRIVATE_DIR", ai_router.PRIVATE_DIR)
    # Verify the patch worked
    print(f"queue_module.generate_card = {queue_module.generate_card}")
    
    # Patch process_one to add debug output
    original_process_one = queue_module.process_one
    async def debug_process_one():
        try:
            result = await original_process_one()
            return result
        except Exception as e:
            print(f"process_one exception: {type(e).__name__}: {e}")
            import traceback
            traceback.print_exc()
            raise
    monkeypatch.setattr(queue_module, "process_one", debug_process_one)
    
    response = client.post(base + "/batches", files=files, data={"options":json.dumps({"fields":["title","description"]})})
    assert response.status_code == 200, response.text
    batch_id = response.json()["batch_id"]
    async def consume():
        for _ in range(17):
            results = []
            for _ in range(3):
                try:
                    result = await queue_module.process_one()
                    results.append(result)
                except Exception as e:
                    print(f"process_one raised: {type(e).__name__}: {e}")
                    import traceback
                    traceback.print_exc()
                    results.append(False)
            assert all(results), f"Some process_one calls failed: {results}"
    asyncio.run(consume())
    state = client.get(base + "/batches/" + batch_id).json()
    print(f"DEBUG: state = {state}")
    for item in state["items"]:
        if item["status"] == "error":
            print(f"ERROR: {item['filename']}: {item['message']}")
    assert state["done"] == 51 and state["errors"] == 0
    assert state["status"] == "completed"
    assert client.get(base + "/products").json()["total"] == 51
    card = client.get(base + "/products").json()["items"][0]
    assert client.get(card["image_url"]).status_code == 200
    stream = client.get(base + "/batches/" + batch_id + "/events")
    assert '"done": 51' in stream.text
    client.post("/api/v1/auth/logout")
    login(client)
    assert client.get(card["image_url"]).status_code == 404


def test_claude_tool_validation_and_navigation(monkeypatch):
    import asyncio
    from app.services import claude
    from app.schemas.generation import DomainDecision
    monkeypatch.setattr(claude, "validate_domain", AsyncMock(return_value=DomainDecision(allowed=True, reason="navigation")))
    monkeypatch.setattr(claude,"request_claude", AsyncMock(return_value={"content":[{"type":"tool_use","name":"navigate","input":{"route":"billing"}}]}))
    assert asyncio.run(claude.copilot("Відкрий тарифи")) == {"action":"navigate","route":"billing"}
    monkeypatch.setattr(claude,"request_claude", AsyncMock(return_value={"content":[{"type":"tool_use","name":"navigate","input":{"route":"https://evil.example"}}]}))
    from fastapi import HTTPException
    with pytest.raises(HTTPException):
        asyncio.run(claude.copilot("Зміни адресу"))
    monkeypatch.setattr(claude,"request_claude", AsyncMock(return_value={"content":[{"type":"tool_use","name":"reply","input":{"message":claude.REFUSAL}}]}))
    assert asyncio.run(claude.copilot("Напиши вірш"))["message"] == claude.REFUSAL


def test_sync_idempotency_and_prom_status_are_workspace_scoped(environment, monkeypatch):
    import httpx
    client, factory = environment
    identity = register_user(client, factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    card = client.post(base + "/products", json=product()).json()
    client.post(base + "/products/confirm", json={"card_ids":[card["id"]]})
    client.put(base + "/connections", json={"destination":"prom", "token":"test-token"})
    pushed = AsyncMock(return_value={"status":"pending","import_id":"123"})
    monkeypatch.setattr("app.services.saas_exports.ExportService.push", pushed)
    payload = {"card_ids":[card["id"]],"destinations":["prom"],"request_key":"unique-sync-operation-123"}
    first = client.post(base + "/sync", json=payload)
    assert first.status_code == 200, first.text
    assert client.post(base + "/sync", json=payload).json() == first.json()
    assert pushed.await_count == 1
    run_id = first.json()["prom"]["run_id"]
    original = httpx.AsyncClient
    monkeypatch.setattr("app.routers.exports.httpx.AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(lambda req: httpx.Response(200,json={"status":"SUCCESS","created":1,"with_errors_count":0}))))
    refreshed = client.post(base + "/sync/" + run_id + "/prom/status")
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["status"] == "success"
    client.post("/api/v1/auth/logout")
    other = login(client)
    other_base = "/api/v1/workspaces/" + other["workspaces"][0]["id"]
    assert client.post(other_base + "/sync/" + run_id + "/prom/status").status_code in {403,404}


def test_logout_revokes_copied_jwt(environment):
    client, _ = environment
    login(client)
    token = client.cookies.get("pim_session")
    client.post("/api/v1/auth/logout")
    response = client.get("/api/v1/auth/me",headers={"Authorization":"Bearer " + token})
    assert response.status_code == 401


def test_missing_product_data_is_highlighted_in_log(environment):
    client, _ = environment
    data = login(client)
    base = "/api/v1/workspaces/" + data["workspaces"][0]["id"]
    response = client.post(base + "/products",json={"sku":"MISSING-1","title":"Неповна картка"})
    assert response.status_code == 200
    logs = client.get(base + "/logs").json()
    assert logs[0]["status"] == "missing"
    assert "Відсутні дані" in logs[0]["message"]
    exported = client.get(base + "/logs/export/xlsx")
    workbook = load_workbook(BytesIO(exported.content))
    assert workbook.active["A2"].fill.fgColor.rgb.endswith("FEF3C7")
    workbook.close()


def test_parallel_creates_cannot_exceed_sku_limit(environment):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    client, factory = environment
    identity = register_user(client, factory)
    wid = identity["workspaces"][0]["id"]
    with factory() as db:
        workspace = db.get(Workspace,wid)
        workspace.product_count = 4999
        db.commit()
    barrier = Barrier(2)
    def create(index):
        barrier.wait()
        return client.post("/api/v1/workspaces/" + wid + "/products",json=product("PARALLEL-" + str(index))).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        codes = sorted(pool.map(create,[1,2]))
    assert codes == [200,409]
    with factory() as db:
        assert db.get(Workspace,wid).product_count == 5000


def test_google_oauth_state_pkce_nonce_and_verified_identity(environment, monkeypatch):
    from urllib.parse import parse_qs, urlparse
    import httpx
    from pydantic import SecretStr
    client, factory = environment
    monkeypatch.setattr(settings,"google_oauth_client_id","test-client-id")
    monkeypatch.setattr(settings,"google_oauth_client_secret",SecretStr("test-secret"))
    response = client.post("/api/v1/auth/google/start",json={"workspace_name":"Google team","account_type":"Company"})
    assert response.status_code == 200, response.text
    query = parse_qs(urlparse(response.json()["url"]).query)
    assert query["code_challenge_method"] == ["S256"]
    nonce = query["nonce"][0]
    monkeypatch.setattr("google.oauth2.id_token.verify_oauth2_token", lambda token, request, audience, **kwargs: {"nonce":nonce,"email_verified":True,"sub":"google-subject","email":"person@gmail.com","name":"Google owner"})
    original = httpx.AsyncClient
    monkeypatch.setattr("app.routers.auth.httpx.AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(lambda req: httpx.Response(200,json={"id_token":"verified-test-token"}))))
    callback = client.get("/api/v1/auth/google/callback",params={"state":query["state"][0],"code":"one-time-code"})
    assert callback.status_code == 200, callback.text
    identity = client.get("/api/v1/auth/me").json()
    assert identity["user"]["email"] == "person@gmail.com"
    assert identity["workspaces"][0]["name"] == "Google team"
    assert identity["workspaces"][0]["account_type"] == "Company"


def test_subscription_catalogue_matches_all_phase_two_tiers(environment):
    client, _ = environment
    data = client.get("/api/v1/plans").json()
    for name, values in {"LITE":(19,5000,3,1), "STANDARD":(29,12000,5,3), "PRO":(49,30000,15,10)}.items():
        plan = data[name]
        assert (plan["price"],plan["sku_limit"],plan["suppliers"],plan["managers"]) == values
        assert plan["currency"] == "EUR" and plan["billing_interval"] == "month"
        assert plan["marketplaces"] == 10 and plan["updates_per_hour"] == 1
        assert plan["rozetka_parser"] and plan["basic_upload"]
        assert plan["mcp_price"] is None
        assert plan["popular"] is (name == "STANDARD")


def test_subscription_persists_mcp_and_records_only_real_changes(environment):
    client, factory = environment
    identity = register_user(client,factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"] + "/subscription"
    assert client.get(base + "/history").json() == []
    response = client.put(base,json={"plan":"LITE","mcp_enabled":True,"expected_plan":"LITE","expected_mcp_enabled":False})
    assert response.status_code == 200, response.text
    current = client.get(base).json()
    assert current["mcp_enabled"] and current["can_manage"]
    assert current["sku_remaining"] == 5000 and current["monthly_price"] == 19
    assert current["billing_mode"] == "beta" and current["payment_connected"] is False
    assert client.put(base,json={"plan":"LITE","mcp_enabled":True}).status_code == 200
    history = client.get(base + "/history").json()
    assert len(history) == 1
    assert history[0]["actor_id"] == identity["user"]["id"]
    assert history[0]["previous_mcp_enabled"] is False and history[0]["mcp_enabled"] is True


def test_subscription_rejects_stale_tab_without_changing_history(environment):
    client, factory = environment
    identity = register_user(client,factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"] + "/subscription"
    assert client.put(base,json={"plan":"STANDARD","mcp_enabled":True}).status_code == 200
    stale = client.put(base,json={"plan":"PRO","mcp_enabled":False,"expected_plan":"LITE","expected_mcp_enabled":False})
    assert stale.status_code == 409
    assert client.get(base).json()["plan"] == "STANDARD"
    assert len(client.get(base + "/history").json()) == 1


def test_subscription_downgrade_checks_member_limit(environment):
    from app.models.saas import Membership
    client, factory = environment
    identity = register_user(client,factory)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid + "/subscription"
    assert client.put(base,json={"plan":"PRO"}).status_code == 200
    with factory() as db:
        for index in range(2):
            user = User(email=f"manager{index}@example.com",name="Manager")
            db.add(user); db.flush()
            db.add(Membership(workspace_id=wid,user_id=user.id,role="manager"))
        db.commit()
    assert client.get(base).json()["managers_used"] == 2
    response = client.put(base,json={"plan":"LITE"})
    assert response.status_code == 409 and "учасників" in response.json()["message"]
    assert client.put(base,json={"plan":"STANDARD"}).status_code == 200


def test_subscription_readonly_for_nonowner_and_history_isolated(environment):
    from app.models.saas import Membership
    client, factory = environment
    owner = register_user(client,factory)
    wid = owner["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid + "/subscription"
    client.put(base,json={"plan":"STANDARD"})
    client.post("/api/v1/auth/logout")
    other = register_user(client,factory,"member@example.com")
    assert client.get(base + "/history").status_code == 404
    with factory() as db:
        db.add(Membership(workspace_id=wid,user_id=other["user"]["id"],role="manager")); db.commit()
    assert client.get(base).json()["can_manage"] is False
    assert client.put(base,json={"plan":"PRO"}).status_code == 403
    own_base = "/api/v1/workspaces/" + other["workspaces"][0]["id"] + "/subscription"
    assert client.get(own_base + "/history").json() == []


@pytest.mark.parametrize("plan,limit",[("LITE",5000),("STANDARD",12000),("PRO",30000)])
def test_subscription_exact_sku_boundary_for_every_plan(environment, plan, limit):
    client, factory = environment
    identity = register_user(client,factory)
    wid = identity["workspaces"][0]["id"]
    base = "/api/v1/workspaces/" + wid
    client.put(base + "/subscription",json={"plan":plan})
    with factory() as db:
        workspace = db.get(Workspace,wid); workspace.product_count = limit - 1; db.commit()
    first = client.post(base + "/products",json=product("BOUNDARY"))
    assert first.status_code == 200
    assert client.post(base + "/products",json=product("OVER-LIMIT")).status_code == 409
    current = client.get(base + "/subscription").json()
    assert current["used"] == limit and current["sku_remaining"] == 0
    assert current["utilization_percent"] == 100


def test_duplicate_sku_does_not_consume_subscription_capacity(environment):
    client, factory = environment
    identity = register_user(client,factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    assert client.post(base + "/products",json=product()).status_code == 200
    assert client.post(base + "/products",json=product()).status_code == 409
    assert client.get(base + "/subscription").json()["used"] == 1
