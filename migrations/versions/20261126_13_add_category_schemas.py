"""Create category_schemas table with indexes.

Revision ID: 20261126_13
Revises: 20261126_12
Create Date: 2026-11-26 12:00:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261126_13"
down_revision = "20261126_12"
branch_labels = None
depends_on = None

TABLE_NAME = "category_schemas"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table(TABLE_NAME):
        op.create_table(
            TABLE_NAME,
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("category", sa.String(150), nullable=False, index=True),
            sa.Column("version", sa.Integer, default=1, nullable=False),
            sa.Column("schema_json", JSONB().with_variant(sa.Text, "sqlite"), nullable=False),
            sa.Column("marketplace_map", JSONB().with_variant(sa.Text, "sqlite"), nullable=False, default={}),
            sa.Column("is_active", sa.Boolean, default=True, nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), default=sa.func.now(), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), default=sa.func.now(), onupdate=sa.func.now(), nullable=False),
            sa.UniqueConstraint("workspace_id", "category", "version", name="uq_category_schema_ws_cat_ver"),
        )

        op.create_index(
            "ix_category_schemas_workspace_category",
            TABLE_NAME,
            ["workspace_id", "category"],
        )
        op.create_index(
            "ix_category_schemas_workspace_active",
            TABLE_NAME,
            ["workspace_id", "is_active"],
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table(TABLE_NAME):
        op.drop_index("ix_category_schemas_workspace_active", table_name=TABLE_NAME)
        op.drop_index("ix_category_schemas_workspace_category", table_name=TABLE_NAME)

        op.drop_table(TABLE_NAME)