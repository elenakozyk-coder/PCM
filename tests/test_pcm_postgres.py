"""Native PostgreSQL migration check. Opt in with PCM_TEST_DATABASE_URL."""
import os

import pytest
from sqlalchemy import text

from app.config import PROJECT_ROOT, settings
from database_helpers import isolated_engine


@pytest.mark.skipif(not os.environ.get("PCM_TEST_DATABASE_URL"), reason="Dedicated PostgreSQL test URL is not configured")
def test_postgres_migration_preserves_legacy_data_and_enforces_native_document_types(tmp_path, monkeypatch):
    from alembic import command
    from alembic.config import Config
    engine, cleanup = isolated_engine(tmp_path)
    monkeypatch.setattr(settings, "database_url", engine.url.render_as_string(hide_password=False))
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    try:
        command.upgrade(config, "20261018_04")
        with engine.begin() as db:
            db.execute(text("INSERT INTO saas_users (id,email,full_name,is_guest,onboarded,created_at) VALUES ('legacy-user','legacy@example.com','Legacy',false,true,CURRENT_TIMESTAMP)"))
            db.execute(text("INSERT INTO saas_workspaces (id,name,account_type,plan,mcp_enabled,product_count,owner_id,created_at) VALUES ('legacy-workspace','Preserved','Company','LITE',false,1,'legacy-user',CURRENT_TIMESTAMP)"))
            db.execute(text("INSERT INTO saas_memberships (id,workspace_id,user_id,role) VALUES ('legacy-membership','legacy-workspace','legacy-user','owner')"))
            db.execute(text("""INSERT INTO saas_cards (id,workspace_id,sku,barcode,title,description,category,currency,attributes,image_urls,status,notes,version,created_at)
                VALUES ('legacy-card','legacy-workspace','000007','','Original product','Original description','','UAH',:attributes,'[]','draft','',1,CURRENT_TIMESTAMP)"""), {"attributes": '{"brand":"Preserved"}'})
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        with engine.begin() as db:
            types = dict(db.execute(text("SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='saas_cards'")).all())
            assert all(types[field] == "jsonb" for field in ("attributes", "translations", "marketplaces"))
            assert types["seo_tags"] == "_text"
            assert db.execute(text("SELECT sku,attributes->>'brand' FROM saas_cards WHERE id='legacy-card'")).one() == ("000007", "Preserved")
            assert db.execute(text("SELECT role FROM saas_memberships WHERE id='legacy-membership'")).scalar_one() == "boss"
            db.execute(text("UPDATE saas_cards SET translations=CAST(:translations AS jsonb), seo_tags=ARRAY['tag'], marketplaces=CAST(:marketplaces AS jsonb) WHERE id='legacy-card'"),
                       {"translations": '{"uk":{"title":"Українська назва"}}', "marketplaces": '{"prom":true}'})
            assert db.execute(text("SELECT translations->'uk'->>'title', seo_tags[1] FROM saas_cards")).one() == ("Українська назва", "tag")
            indexes = list(db.execute(text("SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema() AND tablename='saas_cards'")))
            assert sum("USING gin" in row[0] for row in indexes) == 3
            action_types = dict(db.execute(text("SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='pcm_ai_actions'")).all())
            assert action_types["input"] == action_types["result"] == "jsonb"
            feed_types = dict(db.execute(text("SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='pcm_xml_feeds'")).all())
            assert feed_types["summary"] == "jsonb" and feed_types["body_gzip"] == "bytea"
            assert db.execute(text("SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='pcm_xml_feed_images'")).scalar_one() == 1
            billing_columns = set(db.execute(text("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='pcm_checkout_orders'")).scalars())
            assert {"amount_minor", "currency", "merchant_id", "test_mode", "provider_id", "next_check_at", "last_error"}.issubset(billing_columns)
            assert db.execute(text("SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='pcm_billing_receipts'")).scalar_one() == 1
            assert db.execute(text("SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='saas_batch_items' AND column_name='ticket_reservation_id'")).scalar_one() == 1
    finally:
        cleanup()
