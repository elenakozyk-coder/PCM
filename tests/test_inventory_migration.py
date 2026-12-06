from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from app.config import PROJECT_ROOT, settings
from app.models.inventory import Warehouse
from app.models.saas import Card, User, Workspace
from database_helpers import isolated_engine


def test_inventory_migration_preserves_catalogue_and_refuses_destructive_downgrade(tmp_path, monkeypatch):
    engine, cleanup = isolated_engine(tmp_path)
    monkeypatch.setattr(settings, "database_url", engine.url.render_as_string(hide_password=False))
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    try:
        command.upgrade(config, "20261021_09")
        from app.main import ensure_local_columns
        ensure_local_columns(engine)
        with Session(engine) as db:
            user = User(email="preserved@example.com", full_name="Preserved")
            db.add(user)
            db.flush()
            workspace = Workspace(name="Preserved", owner_id=user.id)
            db.add(workspace)
            db.flush()
            card = Card(workspace_id=workspace.id, sku="000-KEEP", title="Original", description="Unchanged", price="123.45")
            db.add(card)
            db.flush()
            wid, cid = workspace.id, card.id
            db.commit()
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        schema = inspect(engine)
        assert "uq_cards_workspace_id" in {index["name"] for index in schema.get_indexes("saas_cards")}
        assert len(schema.get_foreign_keys("pcm_stock_balances")) == 3
        assert len(schema.get_foreign_keys("pcm_stock_ledgers")) == 4
        # Empty downgrade is reversible; catalogue records and their audit survive.
        command.downgrade(config, "20261021_09")
        command.upgrade(config, "head")
        with Session(engine) as db:
            card = db.get(Card, cid)
            assert card.sku == "000-KEEP" and str(card.price) == "123.45"
            db.add(Warehouse(workspace_id=wid, name="Keep history", location="", is_active=True))
            db.commit()
        with pytest.raises(RuntimeError, match="not empty"):
            command.downgrade(config, "20261021_09")
        with engine.connect() as db:
            assert db.execute(select(Warehouse.name)).scalar_one() == "Keep history"
    finally:
        cleanup()
