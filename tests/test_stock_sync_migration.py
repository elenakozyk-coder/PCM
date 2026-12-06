from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import PROJECT_ROOT, settings
from app.models.inventory import ProductFamily, ProductVariant, StockBalance, StockLedger, Warehouse
from app.models.saas import Card, User, Workspace
from app.models.stock_sync import PromStockGate, StockSyncTarget
from database_helpers import isolated_engine


def test_stock_outbox_migration_preserves_inventory_and_starts_disabled(tmp_path, monkeypatch):
    engine, cleanup = isolated_engine(tmp_path)
    monkeypatch.setattr(settings, "database_url", engine.url.render_as_string(hide_password=False))
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    try:
        command.upgrade(config, "20261107_10")
        from app.main import ensure_local_columns
        ensure_local_columns(engine)
        with Session(engine) as db:
            user = User(email="stock-migration@example.com")
            db.add(user); db.flush()
            workspace = Workspace(owner_id=user.id, name="Preserved stock")
            db.add(workspace); db.flush()
            card = Card(workspace_id=workspace.id, sku="LEGACY-STOCK", title="Preserved", price="10")
            family = ProductFamily(workspace_id=workspace.id, base_name="Family")
            warehouse = Warehouse(workspace_id=workspace.id, name="Warehouse")
            db.add_all([card, family, warehouse]); db.flush()
            variant = ProductVariant(workspace_id=workspace.id, family_id=family.id, card_id=card.id)
            db.add(variant); db.flush()
            db.add(StockBalance(workspace_id=workspace.id, warehouse_id=warehouse.id, variant_id=variant.id, available_quantity=3, reserved_quantity=0))
            db.add(StockLedger(workspace_id=workspace.id, warehouse_id=warehouse.id, variant_id=variant.id,
                change_type="import", operation_key="legacy-stock-import", fingerprint="", available_delta=3, reserved_delta=0,
                available_after=3, reserved_after=0, notes="Preserved ledger"))
            wid, vid = workspace.id, variant.id
            db.commit()
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        with Session(engine) as db:
            assert db.scalar(select(StockBalance.available_quantity)) == 3
            assert db.scalar(select(func.count()).select_from(StockLedger)) == 1
            assert db.scalar(select(func.count()).select_from(StockSyncTarget)) == 0
            assert db.scalar(select(func.count()).select_from(PromStockGate)) == 0
            db.add(StockSyncTarget(workspace_id=wid, variant_id=vid, remote_id="123", sku="LEGACY-STOCK", credential_hash="", enabled=False))
            db.commit()
        with pytest.raises(RuntimeError, match="not empty"):
            command.downgrade(config, "20261107_10")
        with Session(engine) as db:
            assert db.scalar(select(StockBalance.available_quantity)) == 3
            assert db.scalar(select(func.count()).select_from(StockSyncTarget)) == 1
    finally:
        cleanup()
