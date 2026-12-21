"""Persist AI summaries and image descriptions alongside product documents."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261213_01"
down_revision = "20261212_02"
branch_labels = None
depends_on = None


def upgrade():
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("saas_cards")}
    if "short_summary" not in columns:
        op.add_column("saas_cards", sa.Column("short_summary", sa.String(500), nullable=False, server_default=""))
    if "image_metadata" not in columns:
        op.add_column("saas_cards", sa.Column("image_metadata", sa.JSON().with_variant(JSONB(), "postgresql"),
                                              nullable=False, server_default="{}"))


def downgrade():
    op.drop_column("saas_cards", "image_metadata")
    op.drop_column("saas_cards", "short_summary")
