"""Opt-in PostgreSQL tests use a new private schema, never the public catalog."""
import os
from uuid import uuid4

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url


def isolated_engine(tmp_path):
    configured = os.environ.get("PCM_TEST_DATABASE_URL")
    if not configured:
        engine = create_engine("sqlite:///" + (tmp_path / "saas.db").as_posix(), connect_args={"check_same_thread": False})
        return engine, engine.dispose
    url = make_url(configured)
    if not url.drivername.startswith("postgresql"):
        raise ValueError("PCM_TEST_DATABASE_URL must point to a dedicated PostgreSQL test database")
    schema = "pcm_test_" + uuid4().hex
    admin = create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = url.update_query_dict({"options": "-csearch_path=" + schema})
    engine = create_engine(url)
    def cleanup():
        engine.dispose()
        # schema is generated locally from a fixed prefix + UUID, never user input.
        with admin.connect() as db:
            db.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin.dispose()
    return engine, cleanup
