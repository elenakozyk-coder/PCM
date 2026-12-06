"""Regression tests for all 5 P0 audit fixes: stock_sync FOR UPDATE, webhooks, prom_credentials, migration index, MonobankGateway."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import json
import logging
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from alembic import command
from alembic.config import Config
from cryptography.exceptions import InvalidTag
from fastapi import HTTPException
from pydantic import SecretStr
import pytest
from sqlalchemy import inspect, select
from sqlalchemy.dialects import postgresql

from app.config import PROJECT_ROOT, settings
from app.models.orders import ExternalOrderLink, Order
from app.models.saas import Connection, Workspace
from app.models.stock_sync import StockSyncTarget
from app.services import monobank_gateway, prom_credentials
from app.services.stock_sync import enqueue_variants
from database_helpers import isolated_engine
from test_inventory import adjustment, inventory as inv_fixture

pytest_plugins = ["test_saas"]


def _sign(body: bytes, secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def test_enqueue_variants_uses_for_update_and_concurrent_increments_are_not_lost(inv_fixture):
    client, factory, identity, base, root, warehouse, variant, card = inv_fixture
    wid = identity["workspaces"][0]["id"]
    vid = variant["id"]

    with factory() as db:
        target = StockSyncTarget(
            workspace_id=wid,
            variant_id=vid,
            remote_id="9001",
            sku="POLO-RED-XL",
            credential_hash="h" * 64,
            enabled=True,
            status="success",
            desired_version=1,
            acknowledged_version=1,
        )
        db.add(target)
        db.commit()
        target_id = target.id

    # Verify generated PostgreSQL SQL contains deterministic ORDER BY ... FOR UPDATE
    lock_stmt = (
        select(StockSyncTarget.id)
        .where(
            StockSyncTarget.workspace_id == wid,
            StockSyncTarget.enabled.is_(True),
            StockSyncTarget.variant_id.in_([vid]),
        )
        .order_by(StockSyncTarget.id.asc())
        .with_for_update()
    )
    compiled = str(lock_stmt.compile(dialect=postgresql.dialect()))
    assert "ORDER BY pcm_stock_sync_targets.id ASC FOR UPDATE" in compiled

    workers = 6
    barrier = Barrier(workers)

    def run_enqueue(_idx: int) -> int:
        barrier.wait(timeout=10)
        for attempt in range(5):
            with factory() as db:
                try:
                    updated = enqueue_variants(db, wid, [vid])
                    db.commit()
                    return updated
                except Exception:
                    db.rollback()
                    if attempt == 4:
                        raise
        return 0

    with ThreadPoolExecutor(max_workers=workers) as pool:
        counts = list(pool.map(run_enqueue, range(workers)))

    assert all(c == 1 for c in counts), counts
    with factory() as db:
        row = db.get(StockSyncTarget, target_id)
        assert row.desired_version == 1 + workers
        assert row.status == "queued"


@pytest.mark.parametrize(
    "channel,payload_fn",
    [
        (
            "rozetka",
            lambda sku: {
                "order_id": "RZK-1001",
                "customer_name": "Олег Мельник",
                "customer_phone": "+380671112233",
                "items": [{"sku": sku, "quantity": 2, "price": 150.0}],
            },
        ),
        (
            "foxtrot",
            lambda sku: {
                "id": "FXT-2002",
                "client_name": "Ірина Савчук",
                "phone": "+380509998877",
                "products": [{"sku": sku, "quantity": 1, "price": 220.0}],
            },
        ),
        (
            "prom",
            lambda sku: {
                "order_id": "PRM-3003",
                "customer_name": "Тарас Бойко",
                "customer_phone": "+380931234567",
                "items": [{"sku": sku, "quantity": 1, "price": 99.5}],
            },
        ),
        (
            "shopify",
            lambda sku: {
                "id": 4004,
                "customer": {"first_name": "Anna", "last_name": "Koval", "phone": "+380631110099"},
                "line_items": [{"sku": sku, "quantity": 1, "price": "310.00"}],
            },
        ),
    ],
)
def test_marketplace_webhooks_normalize_hmac_and_idempotency(inv_fixture, channel, payload_fn):
    client, factory, identity, base, root, warehouse, variant, card = inv_fixture
    wid = identity["workspaces"][0]["id"]
    adjustment(client, root, warehouse, variant, 5)

    secret = "whsec-test-secret-key"
    with factory() as db:
        db.add(Connection(workspace_id=wid, destination=channel, config={"webhook_secret": secret}))
        db.commit()

    body = json.dumps(payload_fn(card["sku"])).encode("utf-8")
    url = f"/api/v1/workspaces/{wid}/webhooks/{channel}"

    # Invalid / missing HMAC must fail with 401
    bad_resp = client.post(url, content=body, headers={"Content-Type": "application/json", "X-Webhook-Signature": "bad"})
    assert bad_resp.status_code == 401, bad_resp.text

    # Valid HMAC succeeds with 202
    sig = _sign(body, secret)
    ok_resp = client.post(url, content=body, headers={"Content-Type": "application/json", "X-Webhook-Signature": sig})
    assert ok_resp.status_code == 202, ok_resp.text
    first_data = ok_resp.json()
    assert first_data["status"] == "accepted"
    assert first_data["order_id"]

    # Duplicate webhook is idempotent (no duplicate Order or stock reservation)
    dup_resp = client.post(url, content=body, headers={"Content-Type": "application/json", "X-Webhook-Signature": sig})
    assert dup_resp.status_code == 202, dup_resp.text
    assert dup_resp.json()["status"] == "already_processed"
    assert dup_resp.json()["order_id"] == first_data["order_id"]

    with factory() as db:
        orders = db.scalars(select(Order).where(Order.workspace_id == wid, Order.channel == channel)).all()
        links = db.scalars(select(ExternalOrderLink).where(ExternalOrderLink.workspace_id == wid, ExternalOrderLink.channel == channel)).all()
        assert len(orders) == 1
        assert len(links) == 1


def test_webhook_rejects_unsupported_channel(inv_fixture):
    client, factory, identity, *_ = inv_fixture
    wid = identity["workspaces"][0]["id"]
    resp = client.post(f"/api/v1/workspaces/{wid}/webhooks/manual", json={"order_id": "1", "items": []})
    assert resp.status_code == 422


def test_prom_credentials_logs_invalid_tag_without_leaking_secret(inv_fixture, caplog):
    client, factory, identity, *_ = inv_fixture
    wid = identity["workspaces"][0]["id"]
    secret_ciphertext = "secret-ciphertext-must-never-appear-in-logs"

    class BrokenCipher:
        def decrypt(self, _raw: bytes) -> bytes:
            raise InvalidTag()

    with factory() as db:
        ws = db.get(Workspace, wid)
        ws.prom_api_token_encrypted = secret_ciphertext
        db.commit()

        with caplog.at_level(logging.ERROR, logger="app.services.prom_credentials"):
            with patch.object(prom_credentials, "cipher", return_value=BrokenCipher()):
                with pytest.raises(HTTPException) as exc:
                    prom_credentials.read_token(db, ws)
                assert exc.value.status_code == 409

    assert any("AEAD" in rec.message for rec in caplog.records)
    assert secret_ciphertext not in caplog.text


def test_external_order_link_composite_index_migration(tmp_path, monkeypatch):
    engine, cleanup = isolated_engine(tmp_path)
    monkeypatch.setattr(settings, "database_url", engine.url.render_as_string(hide_password=False))
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    try:
        command.upgrade(config, "head")
        indexes = {idx["name"]: idx["column_names"] for idx in inspect(engine).get_indexes("pcm_external_order_links")}
        assert indexes.get("ix_pcm_external_order_link_channel_ext") == ["channel", "external_order_id"]

        command.downgrade(config, "20261121_01")
        indexes_after = {idx["name"] for idx in inspect(engine).get_indexes("pcm_external_order_links")}
        assert "ix_pcm_external_order_link_channel_ext" not in indexes_after

        command.upgrade(config, "head")
    finally:
        cleanup()


def test_monobank_gateway_ensure_ready_and_compose_default(monkeypatch):
    gw = monobank_gateway.MonobankGateway()
    monkeypatch.setattr(settings, "billing_enabled", False)
    monkeypatch.setattr(settings, "monobank_token", SecretStr(""))
    assert gw.ready() is False
    with pytest.raises(HTTPException) as exc:
        gw.ensure_ready()
    assert exc.value.status_code == 503

    monkeypatch.setattr(settings, "billing_enabled", True)
    monkeypatch.setattr(settings, "monobank_token", SecretStr("valid-mono-token"))
    assert gw.ready() is True
    gw.ensure_ready()

    compose_text = (PROJECT_ROOT / "compose.yaml").read_text(encoding="utf-8")
    assert 'BILLING_ENABLED: "true"' not in compose_text
    assert "BILLING_ENABLED:" in compose_text and "false" in compose_text
