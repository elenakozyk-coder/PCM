"""Developer utility: freeze the first SaaS revision before distributing it."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from alembic.autogenerate import produce_migrations, render_python_code
from alembic.migration import MigrationContext
from sqlalchemy import create_engine
from app.database.base import Base
import app.models

engine = create_engine("sqlite://")
with engine.connect() as connection:
    context = MigrationContext.configure(connection, opts={"include_object": lambda obj, name, kind, reflected, compare: kind != "table" or name.startswith("saas_")})
    migration = produce_migrations(context, Base.metadata)
    rendered = render_python_code(migration.upgrade_ops).replace("op.create_table(", "create_table(").replace("op.create_index(", "create_index(")
header = '''"""Frozen initial SaaS schema, compatible with an existing local catalog."""
from alembic import op
import sqlalchemy as sa

revision = "20261016_01"
down_revision = None
branch_labels = None
depends_on = None


def create_table(name, *columns, **options):
    if not sa.inspect(op.get_bind()).has_table(name):
        op.create_table(name, *columns, **options)


def create_index(name, table, *columns, **options):
    indexes = sa.inspect(op.get_bind()).get_indexes(table)
    if not any(index["name"] == name for index in indexes):
        op.create_index(name, table, *columns, **options)


def upgrade():
'''
footer = '''

def downgrade():
    raise RuntimeError("Use a reviewed data migration to remove SaaS data")
'''
target = Path(__file__).resolve().parent.parent / "migrations/versions/20261016_01_saas.py"
target.write_text(header + rendered + "\n" + footer, encoding="utf-8")
engine.dispose()
print("Initial SaaS schema frozen")
