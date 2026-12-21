"""Store listing overrides and the latest client write identifier."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "20261212_01"
down_revision = "20261204_04"
branch_labels = None
depends_on = None


def upgrade():
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("saas_cards")}
    if "marketplace_overrides" not in columns:
        op.add_column("saas_cards", sa.Column(
            "marketplace_overrides", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False, server_default=sa.text("'{}'"),
        ))
    if "last_catalog_mutation" not in columns:
        op.add_column("saas_cards", sa.Column("last_catalog_mutation", sa.String(32)))


def downgrade():
    op.drop_column("saas_cards", "marketplace_overrides")
    op.drop_column("saas_cards", "last_catalog_mutation")
