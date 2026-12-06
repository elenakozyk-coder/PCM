"""Orders core + transactional outbox tables."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "20261121_01"
down_revision = "20261108_11"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if not inspector.has_table("pcm_orders"):
        op.create_table(
            "pcm_orders",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("internal_number", sa.String(64), nullable=False, index=True),
            sa.Column("status", sa.String(16), nullable=False, index=True, default="new"),
            sa.Column("channel", sa.String(16), nullable=False, default="manual"),
            sa.Column("external_order_id", sa.String(128), index=True),
            sa.Column("warehouse_id", sa.String(32), nullable=False, index=True),
            sa.Column("total_amount", sa.Numeric(14, 2), nullable=False, default=sa.text("0.00")),
            sa.Column("customer_name", sa.String(200), nullable=False, default=""),
            sa.Column("customer_phone", sa.String(50), nullable=False, default=""),
            sa.Column("delivery_provider", sa.String(32), nullable=False, default="nova_poshta"),
            sa.Column("ttn_number", sa.String(64), nullable=False, default=""),
            sa.Column("assigned_manager_id", sa.String(32), index=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.ForeignKeyConstraint(
                ["workspace_id", "assigned_manager_id"],
                ["saas_memberships.workspace_id", "saas_memberships.user_id"],
            ),
            sa.UniqueConstraint("workspace_id", "internal_number", name="uq_order_internal_number"),
            sa.CheckConstraint("total_amount >= 0", name="ck_order_total_nonnegative"),
            sa.CheckConstraint(
                "status IN ('new','confirmed','packing','shipped','delivered','cancelled','returned')",
                name="ck_order_status",
            ),
            sa.CheckConstraint(
                "delivery_provider IN ('nova_poshta','ukrposhta','meest')",
                name="ck_order_delivery_provider",
            ),
        )
        op.create_index("ix_pcm_orders_workspace_status", "pcm_orders", ["workspace_id", "status"])
        op.create_index("ix_pcm_orders_created_at", "pcm_orders", ["workspace_id", "created_at"])

    if not inspector.has_table("pcm_order_lines"):
        op.create_table(
            "pcm_order_lines",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("order_id", sa.String(32), sa.ForeignKey("pcm_orders.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("variant_id", sa.String(32), nullable=False, index=True),
            sa.Column("sku", sa.String(100), nullable=False, default=""),
            sa.Column("quantity", sa.Integer(), nullable=False, default=1),
            sa.Column("unit_price", sa.Numeric(14, 2), nullable=False, default=sa.text("0.00")),
            sa.Column("cost_price_snapshot", sa.Numeric(14, 2), nullable=False, default=sa.text("0.00")),
            sa.ForeignKeyConstraint(
                ["workspace_id", "variant_id"],
                ["pcm_product_variants.workspace_id", "pcm_product_variants.id"],
            ),
            sa.CheckConstraint("quantity > 0", name="ck_order_line_quantity_positive"),
            sa.CheckConstraint("unit_price >= 0", name="ck_order_line_unit_price_nonnegative"),
            sa.CheckConstraint("cost_price_snapshot >= 0", name="ck_order_line_cost_price_nonnegative"),
        )

    if not inspector.has_table("pcm_external_order_links"):
        op.create_table(
            "pcm_external_order_links",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("channel", sa.String(16), nullable=False, index=True),
            sa.Column("external_order_id", sa.String(128), nullable=False, index=True),
            sa.Column("order_id", sa.String(32), sa.ForeignKey("pcm_orders.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.UniqueConstraint("workspace_id", "channel", "external_order_id", name="uq_external_order_link"),
        )
        op.create_index("ix_pcm_external_order_link_order", "pcm_external_order_links", ["order_id"])

    if not inspector.has_table("pcm_outbox_events"):
        op.create_table(
            "pcm_outbox_events",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("aggregate_type", sa.String(32), nullable=False, index=True),
            sa.Column("aggregate_id", sa.String(64), nullable=False, index=True),
            sa.Column("event_type", sa.String(64), nullable=False),
            sa.Column("payload", postgresql.JSONB().with_variant(sa.JSON(), "sqlite"), nullable=False, default=sa.text("'{}'")),
            sa.Column("status", sa.String(16), nullable=False, index=True, default="pending"),
            sa.Column("retry_count", sa.Integer(), nullable=False, default=0),
            sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False, index=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("sent_at", sa.DateTime(timezone=True)),
            sa.Column("error_message", sa.Text()),
        )
        op.create_index("ix_pcm_outbox_status_next", "pcm_outbox_events", ["status", "next_attempt_at"])
        op.create_index("ix_pcm_outbox_workspace", "pcm_outbox_events", ["workspace_id"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table("pcm_outbox_events") and bind.execute(sa.text("SELECT COUNT(*) FROM pcm_outbox_events")).scalar_one():
        raise RuntimeError("Outbox history is not empty; restore a verified backup instead of dropping delivery state")
    op.drop_table("pcm_outbox_events")
    op.drop_table("pcm_external_order_links")
    op.drop_table("pcm_order_lines")
    op.drop_table("pcm_orders")
