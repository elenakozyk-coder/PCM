import asyncio
from datetime import datetime, timedelta
from unittest.mock import Mock

from alembic import command
from alembic.config import Config
from fastapi import HTTPException
import httpx
from pydantic import SecretStr
import pytest
from sqlalchemy import create_engine, inspect
from tenacity import wait_none

from app.config import PROJECT_ROOT, settings
from app.services import claude
from app.services.saas_exports import HEADERS, SheetsAdapter, PromAdapter
from app.models.saas import Connection
from app.services.security import cipher


def test_migration_on_clean_database(tmp_path, monkeypatch):
    url = "sqlite:///" + (tmp_path / "migrated.db").as_posix()
    monkeypatch.setattr(settings, "database_url", url)
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    command.upgrade(config, "head")
    engine = create_engine(url)
    tables = inspect(engine).get_table_names()
    assert "saas_users" in tables and "saas_batch_items" in tables
    assert "saas_export_runs" in tables
    command.upgrade(config, "head")
    engine.dispose()


def test_claude_rate_limit_backoff_and_model_failure(monkeypatch):
    monkeypatch.setattr(settings, "anthropic_api_key", SecretStr("test"))
    monkeypatch.setattr(settings, "anthropic_model", "claude-sonnet-5-5")
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(429) if len(calls) < 3 else httpx.Response(200, json={"content":[]})
    original = httpx.AsyncClient
    monkeypatch.setattr(claude.httpx,"AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(handler)))
    fast = claude.request_claude.retry_with(wait=wait_none())
    asyncio.run(fast({"messages":[]}))
    assert len(calls) == 3
    monkeypatch.setattr(settings, "anthropic_model", "claude-3-5-sonnet-20241022")
    with pytest.raises(HTTPException) as error:
        asyncio.run(fast({"messages":[]}))
    assert error.value.status_code == 503


def test_sheets_adapter_uses_raw_and_never_clears(monkeypatch):
    api = Mock()
    api.values().get().execute.return_value = {"values":[HEADERS]}
    api.values().append().execute.return_value = {"updates":{"updatedRows":1,"updatedRange":"Products!A2:Q2"}}
    monkeypatch.setattr("app.services.saas_exports.sheets_api", lambda: api)
    connection = Connection(destination="google_sheets", config={"spreadsheet_id":"x" * 25,"worksheet":"Products"})
    result = asyncio.run(SheetsAdapter(connection).push([{"sku":"001","title":"=1+1"}]))
    assert result["status"] == "success"
    assert api.values().append.call_args.kwargs["valueInputOption"] == "RAW"
    api.values().clear.assert_not_called()
    api.values().update.assert_not_called()


def test_prom_api_acceptance_is_pending_not_synced(monkeypatch):
    requests = []
    def handler(request):
        requests.append(request)
        return httpx.Response(200,json={"status":"success","id":"12345"})
    original = httpx.AsyncClient
    monkeypatch.setattr("app.services.saas_exports.httpx.AsyncClient", lambda **kwargs: original(transport=httpx.MockTransport(handler)))
    connection = Connection(destination="prom",secret=cipher().encrypt(b"test-token").decode())
    result = asyncio.run(PromAdapter(connection).push([{"sku":"001","title":"Товар","description":"Опис","price":"5.00","currency":"UAH","attributes":{"prom_category_id":"104"},"image_urls":[]}]))
    assert result["status"] == "pending"
    assert result["import_id"] == "12345"
    assert requests[0].url.path == "/api/v1/products/import_file"
    assert requests[0].headers["authorization"] == "Bearer test-token"
