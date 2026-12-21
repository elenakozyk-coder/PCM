import asyncio
from io import BytesIO
import json
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import HTTPException
import httpx
from openpyxl import load_workbook
from pydantic import SecretStr
import pytest
from sqlalchemy import select, func

from app.config import settings
from app.models.saas import Card, Connection, ExportRun, Membership, SyncLog
from app.models.supplier_import import SupplierImport
from app.schemas.saas import CardInput
from app.services import supplier_files, supplier_queue
from app.services.ai import openrouter, vision, workspace_provider
from app.services.attribute_catalog import catalog
from app.services.import_sources import sheets_snapshot
from app.services.prom_files import workbook, push
from app.services.prom_integration import PromError
from app.services.saas_exports import HEADERS, rows_for, tabular_file
from app.services.supplier_mapping import build_data, source_values, suggest_mapping
from test_saas import environment, product, register_user
from test_supplier_imports import drain


def mapped(parsed):
    return build_data(source_values(SimpleNamespace(raw=parsed.rows[0].values), suggest_mapping(parsed.columns)), None, "UAH")


@pytest.mark.parametrize("format", ["xlsx", "csv"])
@pytest.mark.parametrize("sku", ["000001", "=00001", "'=0001"])
def test_pcm_roundtrip_preserves_typed_attributes_photos_translations_and_zero(format, sku):
    original = CardInput(**product(sku, price="0.00", height_cm="0.000", notes="'=literal", barcode="0000123",
        attributes={"Колір": "Чорний", "Напруга": {"value": 220, "unit": "В"}, "modes": ["A", "B"], "enabled": False, "count": 0},
        translations={"uk": {"title": "Товар", "description": "<p>Опис</p>"}, "ru": {"title": "Товар", "description": "<p>Описание</p>"}},
        seo_tags=["тест", "товар"], marketplaces={"prom": True, "rozetka": False},
        image_urls=["https://example.com/a.jpg", "https://example.com/b.jpg"])).model_dump(mode="json")
    parsed = supplier_files.parse_file(tabular_file([original], format), "products." + format)
    assert mapped(parsed) == original


def test_prom_xlsx_uses_real_triples_and_preserves_identifiers_images_and_units():
    card = CardInput(**product("00001", attributes={"prom_category_id": "104", "Тиск": {"value": "15", "unit": "бар"}, "Режими": ["A", "B"]},
        image_urls=["https://example.com/a.jpg", "https://example.com/b.jpg"], translations={"ru": {"title": "Русское имя", "description": "<p>Русский текст</p>"}})).model_dump(mode="json")
    content = workbook([{**card, "prom_product_id": "123"}])
    book = load_workbook(BytesIO(content), data_only=False)
    assert book.sheetnames == ["Export Products Sheet", "Export Groups Sheet"]
    assert book.active["A2"].value == "00001" and book.active["A2"].data_type == "s"
    book.close()
    result = mapped(supplier_files.parse_file(content, "prom.xlsx"))
    assert result["sku"] == "00001"
    assert result["attributes"]["Тиск"] == {"value": "15", "unit": "бар"}
    assert result["attributes"]["Режими"] == ["A", "B"]
    assert result["attributes"]["prom_product_id"] == "123"
    assert result["image_urls"] == card["image_urls"]
    assert result["translations"]["ru"]["title"] == "Русское имя"


@pytest.mark.parametrize("changes", [{"sku": "X" * 26}, {"price": "0"}, {"attributes": {}}, {"image_urls": ["/api/private.jpg"]}])
def test_prom_file_validation_rejects_unmappable_data_before_network(changes):
    card = product("00001", attributes={"prom_category_id": "104"}, **{})
    card.update(changes)
    with pytest.raises(PromError):
        workbook([card])


def test_public_catalog_has_provenance_without_claiming_foks_access():
    data = catalog()
    assert data["category_count"] == len(data["categories"]) > 3000
    assert data["attribute_count"] == len(data["attributes"]) > 1200
    assert data["source_url"].startswith("https://prom.ua/") and len(data["source_sha256"]) == 64


def sheets_mock(monkeypatch, rows):
    api = Mock()
    api.get().execute.return_value = {"sheets": [{"properties": {"title": "Products", "gridProperties": {"rowCount": len(rows), "columnCount": len(HEADERS)}}}]}
    api.values().get().execute.return_value = {"values": rows}
    monkeypatch.setattr("app.services.sheets_client.sheets_api", lambda: api)
    return api


def setup_account(environment):
    client, factory = environment
    identity = register_user(client, factory)
    base = "/api/v1/workspaces/" + identity["workspaces"][0]["id"]
    return client, factory, base


def test_google_import_is_reviewed_and_preserves_the_same_universal_contract(environment, monkeypatch):
    client, factory, base = setup_account(environment)
    monkeypatch.setattr(supplier_queue, "SessionLocal", factory)
    source = CardInput(**product("00001", attributes={"Тиск": {"value": "15", "unit": "бар"}}, image_urls=["https://example.com/a.jpg"])).model_dump(mode="json")
    api = sheets_mock(monkeypatch, [HEADERS, *rows_for([source])])
    assert client.put(base + "/connections", json={"destination": "google_sheets", "spreadsheet_id": "x" * 25, "worksheet": "Products"}).status_code == 200
    response = client.post(base + "/supplier-imports/google-sheets", json={})
    assert response.status_code == 201, response.text
    job = response.json()
    assert client.get(base + "/products").json()["total"] == 0
    response = client.post(base + "/supplier-imports/" + job["id"] + "/preview", json={"mapping": job["mapping"]})
    assert response.status_code == 200, response.text
    preview = response.json()
    assert preview["summary"]["create"] == 1
    response = client.post(base + "/supplier-imports/" + job["id"] + "/start", json={"revision": preview["revision"], "request_key": "sheets-import-review-001"})
    assert response.status_code == 200, response.text
    drain()
    card = client.get(base + "/products").json()["items"][0]
    assert card["sku"] == "00001" and card["attributes"] == source["attributes"] and card["image_urls"] == source["image_urls"]
    assert card["status"] == "draft"
    assert api.values().get.call_args.kwargs["valueRenderOption"] == "FORMATTED_VALUE"
    api.values().clear.assert_not_called()


def test_sheets_invalid_bounds_do_not_silently_truncate(monkeypatch):
    api = sheets_mock(monkeypatch, [HEADERS])
    api.values().get.reset_mock()
    api.get().execute.return_value["sheets"][0]["properties"]["gridProperties"]["rowCount"] = 40000
    with pytest.raises(supplier_files.FileError):
        sheets_snapshot({"spreadsheet_id": "x" * 25, "worksheet": "Products"}, 1)
    api.values().get.assert_not_called()


def test_import_rechecks_permission_after_reading_google(environment, monkeypatch):
    client, factory, base = setup_account(environment)
    assert client.put(base + "/connections", json={"destination": "google_sheets", "spreadsheet_id": "x" * 25}).status_code == 200
    def snapshot(*args):
        with factory() as db:
            db.scalar(select(Membership)).role = "worker"
            db.commit()
        return supplier_files.parse_file(b'sku;title\nX;Test', 'x.csv')
    monkeypatch.setattr("app.services.import_sources.sheets_snapshot", snapshot)
    assert client.post(base + "/supplier-imports/google-sheets", json={}).status_code == 403
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(SupplierImport)) == 0


def test_openrouter_saved_key_is_used_only_in_its_workspace_and_not_exposed(environment, monkeypatch):
    client, factory, base = setup_account(environment)
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    assert client.put(base + "/integration-credentials", json={"platform": "api_router", "token": "private-workspace-router-key"}).status_code == 200
    assert client.get(base + "/generation/capabilities").json()["provider"] == "OpenRouter"
    assert "private-workspace-router-key" not in client.get(base + "/integration-credentials").text
    with factory() as db:
        config = workspace_provider.resolve(db, base.rsplit("/", 1)[1])
        other = workspace_provider.resolve(db, "unknown-workspace")
        with workspace_provider.use(config):
            assert openrouter.api_key() == "private-workspace-router-key" and vision.selected() == "openrouter"
        with workspace_provider.use(other):
            assert not openrouter.api_key() and vision.selected() == "gemini"
        row = db.scalar(select(Connection).where(Connection.destination == "api_router"))
        row.secret = None
        db.commit()
        with pytest.raises(HTTPException) as cause:
            workspace_provider.resolve(db, base.rsplit("/", 1)[1], config["metadata"])
        assert cause.value.status_code == 409


def test_prom_file_acceptance_is_pending_and_only_documented_fields_are_sent(monkeypatch):
    calls = []
    def handler(request):
        calls.append(request)
        assert request.url.path == "/api/v1/products/import_file"
        assert b'PCM-Prom.xlsx' in request.content and b'images_urls' in request.content
        assert b'name_ua' not in request.content
        return httpx.Response(200, json={"status": "success", "id": 123})
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler)))
    result = asyncio.run(push("secret", [product("SKU1", attributes={"prom_category_id": "104"}, image_urls=["https://example.com/a.jpg"])]))
    assert result["status"] == "pending" and result["import_id"] == "123"
    assert len(calls) == 1


def test_attribute_mapping_accepts_arbitrary_names_and_reports_bad_json(environment):
    client, _, base = setup_account(environment)
    response = client.post(base + "/supplier-imports", data={"supplier_name": "Example"}, files={"file": ("a.csv", "sku;title;Напруга;attributes\nX;Test;220;not-json".encode())})
    job = response.json()
    mapping = {**job["mapping"], "attribute:Напруга": "c2"}
    result = client.post(base + "/supplier-imports/" + job["id"] + "/preview", json={"mapping": mapping})
    assert result.status_code == 200 and result.json()["summary"]["error"] == 1
    mapping.pop("attributes")
    result = client.post(base + "/supplier-imports/" + job["id"] + "/preview", json={"mapping": mapping})
    assert result.status_code == 200 and result.json()["summary"]["create"] == 1


@pytest.mark.parametrize("rotate", [False, True])
def test_batch_uses_workspace_router_and_refunds_if_credential_changes(environment, monkeypatch, rotate):
    from app.services import queue
    from app.models.saas import BatchItem
    from test_generation import photo
    client, factory, base = setup_account(environment)
    monkeypatch.setattr(settings, "openrouter_api_key", SecretStr(""))
    monkeypatch.setattr(settings, "ai_provider", "gemini")
    monkeypatch.setattr(settings, "run_workers", True)
    assert client.put(base + "/integration-credentials", json={"platform": "api_router", "token": "workspace-router-batch-key"}).status_code == 200
    before = client.get(base + "/ai/tickets").json()["remaining"]
    calls = []
    async def generate(*args, **kwargs):
        calls.append(openrouter.api_key())
        assert vision.selected() == "openrouter"
        return CardInput(**product("AI1"))
    monkeypatch.setattr(queue, "generate_card", generate)
    response = client.post(base + "/batches", files={"files": ("photo.png", photo(), "image/png")})
    assert response.status_code == 200, response.text
    if rotate:
        assert client.put(base + "/integration-credentials", json={"platform": "api_router", "token": "rotated-key"}).status_code == 200
    assert asyncio.run(queue.process_one())
    with factory() as db:
        item = db.scalar(select(BatchItem))
        assert item.status == ("error" if rotate else "success")
    assert calls == ([] if rotate else ["workspace-router-batch-key"])
    after = client.get(base + "/ai/tickets").json()["remaining"]
    assert after == before - (0 if rotate else 1)


def test_openrouter_check_probes_generation_without_exposing_account_data(environment, monkeypatch):
    client, _, base = setup_account(environment)
    assert client.put(base + "/integration-credentials", json={"platform": "api_router", "token": "router-test-key"}).status_code == 200
    calls = []
    def handler(request):
        calls.append(request)
        assert request.headers["Authorization"] == "Bearer router-test-key"
        if request.method == "GET":
            assert request.url.path == "/api/v1/key"
            return httpx.Response(200, json={"data": {"label": "private-account", "limit_remaining": 100}})
        assert request.method == "POST" and request.url.path == "/api/v1/chat/completions"
        return httpx.Response(200, json={"choices": [{"message": {"content": "Готово"}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler)))
    result = client.post(base + "/integrations/openrouter/test")
    assert result.status_code == 200 and result.json()["verified"] and result.json()["inference_verified"]
    assert "private-account" not in result.text and len(calls) == 2
