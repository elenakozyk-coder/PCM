"""PCM photo editor, Gemini jobs and AI ticket reservations."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261018_07"
down_revision = "20261018_06"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    inspector = sa.inspect(connection)
    document = JSONB() if connection.dialect.name == "postgresql" else sa.JSON()
    def identifier(): return sa.Column("id", sa.String(32), primary_key=True)
    def workspace(): return sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False)
    def user(): return sa.Column("user_id", sa.String(32), nullable=False)
    tables = {
        "pcm_product_assets": ([identifier(), workspace(), user(), sa.Column("card_id", sa.String(32)), sa.Column("filename", sa.String(128), nullable=False, unique=True), sa.Column("label", sa.String(255), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False)], ["workspace_id", "card_id", "created_at"]),
        "pcm_ticket_periods": ([identifier(), workspace(), sa.Column("starts_at", sa.DateTime(), nullable=False), sa.Column("ends_at", sa.DateTime(), nullable=False), sa.Column("used", sa.Integer(), nullable=False), sa.Column("reserved", sa.Integer(), nullable=False), sa.UniqueConstraint("workspace_id", "starts_at"), sa.CheckConstraint("used >= 0 AND reserved >= 0", name="ck_ticket_period_nonnegative")], ["workspace_id"]),
        "pcm_ticket_wallets": ([sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), primary_key=True), sa.Column("available", sa.Integer(), nullable=False), sa.Column("reserved", sa.Integer(), nullable=False), sa.Column("used", sa.Integer(), nullable=False), sa.CheckConstraint("available >= 0 AND reserved >= 0 AND used >= 0", name="ck_ticket_wallet_nonnegative")], []),
        "pcm_ticket_reservations": ([identifier(), workspace(), user(), sa.Column("period_id", sa.String(32), sa.ForeignKey("pcm_ticket_periods.id", ondelete="CASCADE"), nullable=False), sa.Column("operation_key", sa.String(100), nullable=False), sa.Column("source", sa.String(16), nullable=False), sa.Column("status", sa.String(16), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False), sa.UniqueConstraint("workspace_id", "operation_key"), sa.CheckConstraint("source IN ('monthly','pack')", name="ck_ticket_source"), sa.CheckConstraint("status IN ('held','used','refunded')", name="ck_ticket_state")], ["workspace_id"]),
        "pcm_ticket_pack_requests": ([identifier(), workspace(), user(), sa.Column("request_key", sa.String(64), nullable=False), sa.Column("quantity", sa.Integer(), nullable=False), sa.Column("status", sa.String(24), nullable=False), sa.Column("payment_reference", sa.String(200), unique=True), sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("fulfilled_at", sa.DateTime()), sa.UniqueConstraint("workspace_id", "request_key"), sa.CheckConstraint("quantity IN (100,500,1000)", name="ck_ticket_pack_size")], ["workspace_id"]),
        "pcm_ai_actions": ([identifier(), workspace(), user(), sa.Column("reservation_id", sa.String(32), sa.ForeignKey("pcm_ticket_reservations.id"), nullable=False, unique=True), sa.Column("request_key", sa.String(64), nullable=False), sa.Column("fingerprint", sa.String(64), nullable=False), sa.Column("status", sa.String(24), nullable=False), sa.Column("image_path", sa.String(128), nullable=False), sa.Column("input", document, nullable=False), sa.Column("result", document), sa.Column("message", sa.Text(), nullable=False), sa.Column("claim_id", sa.String(32)), sa.Column("claimed_at", sa.DateTime()), sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("finished_at", sa.DateTime()), sa.UniqueConstraint("workspace_id", "request_key")], ["workspace_id", "status", "created_at"]),
    }
    for name, (columns, indexes) in tables.items():
        if not inspector.has_table(name):
            op.create_table(name, *columns)
            for field in indexes:
                op.create_index("ix_" + name + "_" + field, name, [field])
    if "ticket_reservation_id" not in {column["name"] for column in inspector.get_columns("saas_batch_items")}:
        op.add_column("saas_batch_items", sa.Column("ticket_reservation_id", sa.String(32)))


def downgrade():
    if op.get_bind().execute(sa.text("SELECT id FROM pcm_ticket_reservations WHERE status='held' LIMIT 1")).first():
        raise RuntimeError("Resolve held AI tickets before downgrading the economy schema")
    with op.batch_alter_table("saas_batch_items") as batch:
        batch.drop_column("ticket_reservation_id")
    for name in ("pcm_ai_actions", "pcm_ticket_pack_requests", "pcm_ticket_reservations", "pcm_ticket_wallets", "pcm_ticket_periods", "pcm_product_assets"):
        op.drop_table(name)
