"""Server-priced Monobank orders, contracts, immutable payment receipts and deduplication."""
from alembic import op
import sqlalchemy as sa

revision = "20261021_09"
down_revision = "20261021_08"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    fk = lambda: sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE")
    if not inspector.has_table("pcm_checkout_orders"):
        op.create_table("pcm_checkout_orders",
            sa.Column("id", sa.String(32), primary_key=True), sa.Column("workspace_id", sa.String(32), fk(), nullable=False),
            sa.Column("user_id", sa.String(32), nullable=False), sa.Column("request_key", sa.String(64), nullable=False),
            sa.Column("sku", sa.String(40), nullable=False), sa.Column("quantity", sa.Integer(), nullable=False),
            sa.Column("amount_minor", sa.Integer(), nullable=False), sa.Column("currency", sa.String(3), nullable=False),
            sa.Column("mode", sa.String(16), nullable=False), sa.Column("test_mode", sa.Boolean(), nullable=False),
            sa.Column("status", sa.String(24), nullable=False), sa.Column("provider_id", sa.String(200), unique=True),
            sa.Column("checkout_url", sa.Text()), sa.Column("customer_email", sa.String(320), nullable=False),
            sa.Column("merchant_id", sa.String(100), nullable=False),
            sa.Column("next_check_at", sa.DateTime(), nullable=False), sa.Column("last_error", sa.Text(), nullable=False),
            sa.Column("return_base", sa.String(500), nullable=False), sa.Column("expires_at", sa.DateTime(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("paid_at", sa.DateTime()),
            sa.Column("payment_reference", sa.String(200), unique=True), sa.Column("ticket_request_id", sa.String(32)),
            sa.UniqueConstraint("workspace_id", "request_key"), sa.CheckConstraint("amount_minor > 0 AND quantity > 0", name="ck_checkout_amount"))
        op.create_index("ix_pcm_checkout_orders_workspace_id", "pcm_checkout_orders", ["workspace_id"])
        op.create_index("ix_pcm_checkout_orders_next_check_at", "pcm_checkout_orders", ["next_check_at"])
    if not inspector.has_table("pcm_billing_contracts"):
        op.create_table("pcm_billing_contracts", sa.Column("id", sa.String(200), primary_key=True),
            sa.Column("workspace_id", sa.String(32), fk(), nullable=False),
            sa.Column("order_id", sa.String(32), sa.ForeignKey("pcm_checkout_orders.id"), nullable=False, unique=True),
            sa.Column("sku", sa.String(40), nullable=False), sa.Column("quantity", sa.Integer(), nullable=False),
            sa.Column("amount_minor", sa.Integer(), nullable=False),
            sa.Column("status", sa.String(32), nullable=False), sa.Column("paid_until", sa.DateTime()),
            sa.Column("cancel_at_period_end", sa.Boolean(), nullable=False), sa.Column("test_mode", sa.Boolean(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False))
        op.create_index("ix_pcm_billing_contracts_workspace_id", "pcm_billing_contracts", ["workspace_id"])
    if not inspector.has_table("pcm_billing_receipts"):
        op.create_table("pcm_billing_receipts", sa.Column("id", sa.String(200), primary_key=True),
            sa.Column("workspace_id", sa.String(32), fk(), nullable=False),
            sa.Column("order_id", sa.String(32), sa.ForeignKey("pcm_checkout_orders.id"), nullable=False),
            sa.Column("amount_minor", sa.Integer(), nullable=False), sa.Column("currency", sa.String(3), nullable=False),
            sa.Column("period_end", sa.DateTime()), sa.Column("created_at", sa.DateTime(), nullable=False))
        op.create_index("ix_pcm_billing_receipts_workspace_id", "pcm_billing_receipts", ["workspace_id"])
    if not inspector.has_table("pcm_billing_events"):
        op.create_table("pcm_billing_events", sa.Column("id", sa.String(200), primary_key=True),
            sa.Column("event_type", sa.String(100), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False))


def downgrade():
    for table in ("pcm_billing_events", "pcm_billing_receipts", "pcm_billing_contracts", "pcm_checkout_orders"):
        op.drop_table(table)
