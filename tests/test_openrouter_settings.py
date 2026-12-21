import json
from unittest.mock import AsyncMock

import httpx
from pydantic import SecretStr
from sqlalchemy import select

from app.config import settings
from app.models.saas import Connection, Membership
from app.routers import product_editor
from app.services.security import cipher
from test_generation import photo
from test_saas import environment, login, register_user


def test_openrouter_integration_crud_test_and_delete(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    workspace_id = identity["workspaces"][0]["id"]
    base = f"/api/v1/workspaces/{workspace_id}"

    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "ai_provider", "gemini")

    initial = client.get(base + "/integrations/openrouter")
    assert initial.status_code == 200, initial.text
    assert initial.json() == {
        "configured": False,
        "verified": False,
        "source": "none",
        "model": settings.openrouter_model,
        "default_model": settings.openrouter_model,
        "free_only": settings.ai_free_only,
        "can_manage": True,
    }

    secret_token = "sk-or-v1-test-workspace-key-12345"
    saved = client.put(
        base + "/integrations/openrouter",
        json={"token": secret_token, "model": "google/gemini-2.5-flash"},
    )
    assert saved.status_code == 200, saved.text
    assert secret_token not in saved.text
    assert saved.json()["configured"] is True
    assert saved.json()["verified"] is False
    assert saved.json()["source"] == "workspace"
    assert saved.json()["model"] == "google/gemini-2.5-flash"

    with factory() as db:
        row = db.scalar(
            select(Connection).where(
                Connection.workspace_id == workspace_id,
                Connection.destination == "api_router",
            )
        )
        assert row is not None and row.secret != secret_token
        assert cipher().decrypt(row.secret.encode()).decode() == secret_token

    caps = client.get(base + "/generation/capabilities")
    assert caps.status_code == 200
    assert caps.json()["provider"] == "OpenRouter"
    assert caps.json()["model"] == "google/gemini-2.5-flash"
    assert caps.json()["configured"] is True

    # The key check alone cannot mark inference as verified.
    original_client = httpx.AsyncClient

    def ok_handler(request):
        assert request.headers["Authorization"] == f"Bearer {secret_token}"
        if request.url.path == "/api/v1/key":
            return httpx.Response(200, json={"data": {"label": "ok-key"}})
        assert request.url.path == "/api/v1/chat/completions"
        assert json.loads(request.content)["max_tokens"] == 20
        return httpx.Response(200, json={"choices": [{"message": {"content": "Готово"}}]})

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original_client(transport=httpx.MockTransport(ok_handler)))
    tested = client.post(base + "/integrations/openrouter/test")
    assert tested.status_code == 200, tested.text
    assert tested.json()["verified"] is True
    assert tested.json()["inference_verified"] is True

    status_after_test = client.get(base + "/integrations/openrouter").json()
    assert status_after_test["verified"] is True

    creds_after_test = client.get(base + "/integration-credentials").json()["items"]
    api_router_item = next(item for item in creds_after_test if item["platform"] == "api_router")
    assert api_router_item == {"platform": "api_router", "configured": True, "verified": True}

    # Test rejected key -> marks verified=False
    def fail_handler(request):
        return httpx.Response(401, json={"error": {"message": "Invalid key"}})

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original_client(transport=httpx.MockTransport(fail_handler)))
    failed_test = client.post(base + "/integrations/openrouter/test")
    assert failed_test.status_code == 502
    assert client.get(base + "/integrations/openrouter").json()["verified"] is False

    # Delete key
    deleted = client.delete(base + "/integrations/openrouter")
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["configured"] is False
    assert deleted.json()["verified"] is False
    assert deleted.json()["source"] == "none"


def test_openrouter_proxy_uses_saved_key_or_browser_override(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    workspace_id = identity["workspaces"][0]["id"]
    base = f"/api/v1/workspaces/{workspace_id}"
    proxy = f"/api/ai/openrouter?workspace_id={workspace_id}"
    workspace_key = "sk-or-v1-workspace-fixture"
    browser_key = "sk-or-v1-browser-fixture"
    assert client.put(base + "/integrations/openrouter", json={"token": workspace_key}).status_code == 200
    assert client.get(proxy).json() == {"enabled": True}
    original_client = httpx.AsyncClient
    payload = {"operation": "completion", "completion": {
        "model": "openai/gpt-4o-mini",
        "messages": [{"role": "system", "content": "Пиши українською"}, {"role": "user", "content": "Поверни назву"}],
        "max_tokens": 40,
    }}

    def provider(request):
        assert request.url.host == "openrouter.ai"
        assert request.headers["X-Title"] == "PCM - Product Content Manager"
        if request.url.path.endswith("/key"):
            assert request.headers["Authorization"] == "Bearer " + workspace_key
            return httpx.Response(200, json={"data": {"usage": 1, "limit": 5, "unused": workspace_key}})
        assert json.loads(request.content)["model"] == "openai/gpt-4o-mini"
        assert request.headers["Authorization"] == "Bearer " + browser_key
        return httpx.Response(429, json={"error": {"message": "Перевищено ліміт для " + browser_key}})

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original_client(transport=httpx.MockTransport(provider)))
    result = client.post(proxy, json={"operation": "key"})
    assert result.json() == {"origin": "openrouter", "data": {"usage": 1, "limit": 5}}
    error = client.post(proxy, json=payload, headers={"X-OpenRouter-Key": browser_key, "X-OpenRouter-Model": "openai/gpt-4o-mini"})
    assert error.status_code == 429
    assert error.json()["origin"] == "openrouter"
    assert browser_key not in error.text and workspace_key not in result.text
    assert client.post(proxy, json=payload, headers={"X-OpenRouter-Model": "openrouter/free"}).status_code == 422

    monkeypatch.setattr(settings, "openrouter_proxy_enabled", False)
    assert client.get(proxy).json() == {"enabled": False}
    assert client.post(proxy, json=payload).status_code == 501


def test_openrouter_workspace_key_powers_generate_from_image(environment, monkeypatch):
    client, factory = environment
    identity = register_user(client, factory)
    workspace_id = identity["workspaces"][0]["id"]
    base = f"/api/v1/workspaces/{workspace_id}"

    monkeypatch.setattr(settings, "openai_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    monkeypatch.setattr(settings, "ai_product_generation_provider", "auto")
    monkeypatch.setattr(product_editor, "normalize_image", lambda raw: b"normalized-jpg")

    token = "sk-or-v1-photo-gen-key"
    assert (
        client.put(
            base + "/integrations/openrouter",
            json={"token": token, "model": "google/gemini-2.5-flash"},
        ).status_code
        == 200
    )

    generated_payload = {
        "product": {
            "title": "Рюкзак міський",
            "description": "Міцний рюкзак для ноутбука.\n\nПідходить для щоденних поїздок.",
            "category_suggestion": "Рюкзаки",
            "attributes": {"color": "Чорний", "material": "Ймовірно: поліестер", "style": "Міський"},
        }
    }

    calls = []
    original_client = httpx.AsyncClient

    def handler(request):
        calls.append(request)
        assert request.url.path == "/api/v1/chat/completions"
        assert request.headers["Authorization"] == f"Bearer {token}"
        body = json.loads(request.content.decode())
        assert body["model"] == "google/gemini-2.5-flash"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"content": json.dumps(generated_payload, ensure_ascii=False)},
                    }
                ]
            },
        )

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original_client(transport=httpx.MockTransport(handler)))

    resp = client.post(
        base + "/ai/products/generate-from-image",
        files={"file": ("bag.png", photo(), "image/png")},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["title"] == "Рюкзак міський"
    assert len(calls) == 1


def test_openrouter_permissions_and_validation(environment):
    client, factory = environment
    identity = register_user(client, factory)
    workspace_id = identity["workspaces"][0]["id"]
    base = f"/api/v1/workspaces/{workspace_id}"

    # Validation errors
    assert client.put(base + "/integrations/openrouter", json={}).status_code == 422
    assert client.put(base + "/integrations/openrouter", json={"token": "bad token"}).status_code == 422
    assert client.put(base + "/integrations/openrouter", json={"model": "invalid model!"}).status_code == 422

    # Non-owner forbidden
    with factory() as db:
        member = db.scalar(select(Membership).where(Membership.workspace_id == workspace_id))
        member.role = "manager"
        db.commit()
    assert client.put(base + "/integrations/openrouter", json={"token": "sk-or-v1-test"}).status_code == 403
    assert client.delete(base + "/integrations/openrouter").status_code == 403
    assert client.post(base + "/integrations/openrouter/test").status_code == 403

    # Guest forbidden
    guest = login(client)
    guest_base = f"/api/v1/workspaces/{guest['workspaces'][0]['id']}"
    assert client.put(guest_base + "/integrations/openrouter", json={"token": "sk-or-v1-guest"}).status_code == 403
