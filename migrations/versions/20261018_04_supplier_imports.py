"""Durable, workspace-scoped supplier imports and row receipts."""
from alembic import op
import sqlalchemy as sa

revision = "20261018_04"
down_revision = "20261017_03"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("saas_supplier_imports"):
        op.create_table("saas_supplier_imports",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(32), sa.ForeignKey("saas_users.id"), nullable=False),
            sa.Column("supplier_name", sa.String(120), nullable=False),
            sa.Column("filename", sa.String(200), nullable=False),
            sa.Column("source_note", sa.String(200), nullable=False),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("columns", sa.JSON(), nullable=False),
            sa.Column("mapping", sa.JSON(), nullable=False),
            sa.Column("mode", sa.String(16), nullable=False),
            sa.Column("currency", sa.String(3), nullable=False),
            sa.Column("summary", sa.JSON(), nullable=False),
            sa.Column("revision", sa.Integer(), nullable=False),
            sa.Column("request_key", sa.String(64)),
            *(sa.Column(field, sa.Integer(), nullable=False) for field in ("total", "done", "created", "updated", "skipped", "errors")),
            sa.Column("message", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.Column("finished_at", sa.DateTime()),
            sa.UniqueConstraint("workspace_id", "request_key"))
        for field in ("workspace_id", "user_id", "status", "updated_at"):
            op.create_index("ix_saas_supplier_imports_" + field, "saas_supplier_imports", [field])
    if not inspector.has_table("saas_supplier_import_rows"):
        op.create_table("saas_supplier_import_rows",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("import_id", sa.String(32), sa.ForeignKey("saas_supplier_imports.id", ondelete="CASCADE"), nullable=False),
            sa.Column("row_number", sa.Integer(), nullable=False),
            sa.Column("raw", sa.JSON(), nullable=False),
            sa.Column("source_errors", sa.JSON(), nullable=False),
            sa.Column("sku", sa.String(100), nullable=False),
            sa.Column("data", sa.JSON(), nullable=False),
            sa.Column("action", sa.String(16), nullable=False),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("message", sa.Text(), nullable=False),
            sa.Column("card_id", sa.String(32)),
            sa.Column("expected_version", sa.Integer()),
            sa.UniqueConstraint("import_id", "row_number"))
        for field in ("import_id", "status"):
            op.create_index("ix_saas_supplier_import_rows_" + field, "saas_supplier_import_rows", [field])


def downgrade():
    op.drop_table("saas_supplier_import_rows")
    op.drop_table("saas_supplier_imports")
