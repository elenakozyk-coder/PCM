"""Explicit stock-channel bindings and coalescing transactional outbox."""
from alembic import op
import sqlalchemy as sa

revision = "20261108_11"
down_revision = "20261107_10"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    if not sa.inspect(bind).has_table("pcm_stock_sync_targets"):
        op.create_table("pcm_stock_sync_targets",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("variant_id", sa.String(32), nullable=False), sa.Column("destination", sa.String(16), nullable=False),
            sa.Column("remote_id", sa.String(19), nullable=False), sa.Column("sku", sa.String(100), nullable=False),
            sa.Column("credential_hash", sa.String(64), nullable=False), sa.Column("enabled", sa.Boolean(), nullable=False),
            sa.Column("desired_version", sa.Integer(), nullable=False), sa.Column("acknowledged_version", sa.Integer(), nullable=False),
            sa.Column("status", sa.String(16), nullable=False), sa.Column("attempts", sa.Integer(), nullable=False),
            sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("claim_id", sa.String(32)), sa.Column("claimed_until", sa.DateTime(timezone=True)),
            sa.Column("sent_version", sa.Integer()), sa.Column("sent_quantity", sa.Integer()),
            sa.Column("acknowledged_quantity", sa.Integer()), sa.Column("last_message", sa.String(16000), nullable=False),
            sa.Column("last_synced_at", sa.DateTime(timezone=True)), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(["workspace_id", "variant_id"], ["pcm_product_variants.workspace_id", "pcm_product_variants.id"]),
            sa.UniqueConstraint("workspace_id", "variant_id", "destination"), sa.UniqueConstraint("workspace_id", "destination", "remote_id"),
            sa.CheckConstraint("destination = 'prom'", name="ck_stock_sync_destination"),
            sa.CheckConstraint("status IN ('queued','waiting','reading','sending','success','error','unknown','paused','cancelled')", name="ck_stock_sync_status"),
            sa.CheckConstraint("desired_version >= 1 AND acknowledged_version >= 0 AND acknowledged_version <= desired_version AND attempts >= 0", name="ck_stock_sync_versions"))
        op.create_index("ix_pcm_stock_sync_targets_workspace_id", "pcm_stock_sync_targets", ["workspace_id"])
        op.create_index("ix_stock_sync_due", "pcm_stock_sync_targets", ["status", "next_attempt_at"])
    if not sa.inspect(bind).has_table("pcm_prom_stock_gates"):
        op.create_table("pcm_prom_stock_gates", sa.Column("credential_hash", sa.String(64), primary_key=True),
            sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False), sa.Column("claim_id", sa.String(32)),
            sa.Column("claimed_until", sa.DateTime(timezone=True)), sa.Column("paused", sa.Boolean(), nullable=False))


def downgrade():
    if op.get_bind().execute(sa.text("SELECT COUNT(*) FROM pcm_stock_sync_targets")).scalar_one():
        raise RuntimeError("Stock-sync history is not empty; restore a verified backup instead of dropping delivery state")
    op.drop_table("pcm_stock_sync_targets")
    op.drop_table("pcm_prom_stock_gates")
