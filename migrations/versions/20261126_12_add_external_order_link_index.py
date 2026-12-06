"""Add composite index on pcm_external_order_links(channel, external_order_id).

Revision ID: 20261126_12
Revises: 20261121_01
Create Date: 2026-11-26 10:15:00
"""
from alembic import op
import sqlalchemy as sa

revision = "20261126_12"
down_revision = "20261121_01"
branch_labels = None
depends_on = None

INDEX_NAME = "ix_pcm_external_order_link_channel_ext"
TABLE_NAME = "pcm_external_order_links"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table(TABLE_NAME):
        existing = {idx["name"] for idx in inspector.get_indexes(TABLE_NAME)}
        if INDEX_NAME not in existing:
            op.create_index(
                INDEX_NAME,
                TABLE_NAME,
                ["channel", "external_order_id"],
                unique=False,
            )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table(TABLE_NAME):
        existing = {idx["name"] for idx in inspector.get_indexes(TABLE_NAME)}
        if INDEX_NAME in existing:
            op.drop_index(INDEX_NAME, table_name=TABLE_NAME)
