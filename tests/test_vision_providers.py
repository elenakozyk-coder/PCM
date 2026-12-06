import asyncio
import base64
from copy import deepcopy
from unittest.mock import AsyncMock

from fastapi import HTTPException
import httpx
from pydantic import SecretStr
import pytest
from tenacity import wait_none

from app.config import settings
from app.schemas.magic import EditorDraft
from app.services import generation_provider, magic_queue
from app.services.ai import gemini, image_input, openrouter, vision
from test_generation import photo
from test_pcm_phase3 import VISION, environment, setup_action
from test_saas import product


def test_explicit_provider_never_falls_back_to_other_secret(monkeypatch):
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr("has-a-key"))
    monkeypatch.setattr(settings, "anthropic_api_key", SecretStr("legacy-key"))
    assert vision.selected() == "gemini" and not generation_provider.uses_claude()
    with pytest.raises(HTTPException) as error: vision.ensure_provider()
    assert error.value.status_code == 503


@pytest.mark.parametrize("model,allowed", [("openrouter/free", True), ("vendor/vision:free", True), ("vendor/paid", False)])
def test_openrouter_free_only_configuration(monkeypatch, model, allowed):
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr("test-secret"))
    monkeypatch.setattr(settings, "ai_free_only", True)
    monkeypatch.setattr(settings, "openrouter_model", model)
    if allowed: openrouter.ensure_provider()
    else:
        with pytest.raises(HTTPException): openrouter.ensure_provider()


def test_openrouter_structured_vision_contract(monkeypatch):
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr("test-secret"))
    monkeypatch.setattr(settings, "openrouter_model", "openrouter/free")
    provider = AsyncMock(return_value={"choices": [{"finish_reason": "stop", "message": {"content": __import__("json").dumps(VISION)}}]})
    monkeypatch.setattr(openrouter, "request_openrouter", provider)
    result = asyncio.run(openrouter.extract(b"jpeg", EditorDraft(**product())))
    assert result["product"]["title"] == VISION["product"]["title"]
    payload = provider.call_args.args[0]
    assert payload["model"] == "openrouter/free" and payload["provider"]["require_parameters"] is True
    assert payload["response_format"]["json_schema"]["strict"] is True
    assert payload["messages"][1]["content"][1]["image_url"]["url"] == "data:image/jpeg;base64,anBlZw=="
    assert "models" not in payload


@pytest.mark.parametrize("status,public_status,attempts", [(429, 503, 3), (402, 503, 1), (401, 503, 1)])
def test_openrouter_retries_and_redacts_errors(monkeypatch, status, public_status, attempts):
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr("test-secret"))
    monkeypatch.setattr(settings, "openrouter_model", "openrouter/free")
    calls = []
    def handler(request):
        calls.append(request)
        assert request.url.host == "openrouter.ai" and request.headers["Authorization"] == "Bearer test-secret"
        return httpx.Response(status, json={"error": {"message": "private-provider-secret"}})
    original = httpx.AsyncClient
    monkeypatch.setattr(openrouter.httpx, "AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(handler)))
    monkeypatch.setattr(openrouter, "request_openrouter", openrouter.request_openrouter.retry_with(wait=wait_none()))
    with pytest.raises(HTTPException) as error: asyncio.run(openrouter.extract(b"jpeg", EditorDraft()))
    assert error.value.status_code == public_status and len(calls) == attempts
    assert "private-provider-secret" not in str(error.value.detail)


@pytest.mark.parametrize("source", ["bytes", "base64", "data_uri", "url"])
def test_utility_accepts_supported_image_sources(monkeypatch, source):
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    monkeypatch.setattr(settings, "gemini_api_key", SecretStr("test-secret"))
    raw = photo(); encoded = base64.b64encode(raw).decode()
    image = {"bytes": raw, "base64": encoded, "data_uri": "data:image/png;base64," + encoded, "url": "https://images.example.org/item.png"}[source]
    downloader = AsyncMock(return_value=raw); monkeypatch.setattr(image_input, "download_image", downloader)
    provider = AsyncMock(return_value={"product": product(), "warnings": []}); monkeypatch.setattr(gemini, "extract", provider)
    result = asyncio.run(vision.generate_product(image, "Describe this product"))
    assert result["product"]["sku"] == "SKU-1" and provider.await_count == 1
    assert provider.call_args.args[0].startswith(b"\xff\xd8")
    assert provider.call_args.args[2] == "Describe this product"
    assert downloader.await_count == int(source == "url")


@pytest.mark.parametrize("source", ["http://127.0.0.1/x", "https://127.0.0.1/x", "https://[::1]/x", "https://169.254.169.254/latest", "https://example.org:8443/x", "https://user:pass@example.org/x", "data:image/svg+xml;base64,PHN2Zz4=", "%%%"])
def test_invalid_image_inputs_rejected_before_network(source):
    with pytest.raises(HTTPException) as error: asyncio.run(image_input.load_image(source))
    assert error.value.status_code == 422


def test_dns_resolver_rejects_private_answers_and_returns_pinned_public_ips(monkeypatch):
    async def check():
        resolver = image_input.PublicResolver()
        try:
            monkeypatch.setattr(resolver.resolver, "resolve", AsyncMock(return_value=[{"host": "127.0.0.1"}]))
            with pytest.raises(HTTPException): await resolver.resolve("images.example.org")
            monkeypatch.setattr(resolver.resolver, "resolve", AsyncMock(return_value=[{"host": "93.184.216.34"}]))
            assert (await resolver.resolve("images.example.org"))[0]["host"] == "93.184.216.34"
        finally: await resolver.close()
    asyncio.run(check())


def test_queued_provider_remains_pinned_after_settings_change(environment, monkeypatch):
    client, factory, identity, base, payload, action = setup_action(environment, monkeypatch)
    monkeypatch.setattr(settings, "ai_provider", "openrouter")
    google = AsyncMock(return_value={"product": product(), "warnings": []})
    router = AsyncMock(); monkeypatch.setattr(gemini, "extract", google); monkeypatch.setattr(openrouter, "extract", router)
    assert asyncio.run(magic_queue.process_one())
    assert google.await_count == 1 and router.await_count == 0
    assert client.get(base + "/ai/tickets").json()["provider"] == "OpenRouter"
