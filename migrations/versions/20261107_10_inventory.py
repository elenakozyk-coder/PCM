"""Tenant-scoped inventory, variant links, reservations and stock ledger."""
from alembic import op
import sqlalchemy as sa

revision = "20261107_10"
down_revision = "20261021_09"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    if "uq_cards_workspace_id" not in {index["name"] for index in sa.inspect(bind).get_indexes("saas_cards")}:
        op.create_index("uq_cards_workspace_id", "saas_cards", ["workspace_id", "id"], unique=True)

    def common():
        return [sa.Column("id", sa.String(32), primary_key=True),
                sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False)]

    def warehouse_fk():
        return sa.ForeignKeyConstraint(["workspace_id", "warehouse_id"], ["pcm_warehouses.workspace_id", "pcm_warehouses.id"])

    def variant_fk():
        return sa.ForeignKeyConstraint(["workspace_id", "variant_id"], ["pcm_product_variants.workspace_id", "pcm_product_variants.id"])

    if not sa.inspect(bind).has_table("pcm_warehouses"):
        op.create_table("pcm_warehouses", *common(),
            sa.Column("name", sa.String(100), nullable=False), sa.Column("location", sa.String(255), nullable=False),
            sa.Column("is_active", sa.Boolean(), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("workspace_id", "id"), sa.UniqueConstraint("workspace_id", "name"))
        op.create_index("ix_pcm_warehouses_workspace_id", "pcm_warehouses", ["workspace_id"])
    if not sa.inspect(bind).has_table("pcm_product_families"):
        op.create_table("pcm_product_families", *common(),
            sa.Column("base_name", sa.String(255), nullable=False), sa.Column("brand", sa.String(100), nullable=False),
            sa.Column("description", sa.Text(), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("workspace_id", "id"))
        op.create_index("ix_pcm_product_families_workspace_id", "pcm_product_families", ["workspace_id"])
    if not sa.inspect(bind).has_table("pcm_product_variants"):
        op.create_table("pcm_product_variants", *common(),
            sa.Column("family_id", sa.String(32), nullable=False), sa.Column("card_id", sa.String(32), nullable=False),
            sa.Column("color", sa.String(50), nullable=False), sa.Column("size", sa.String(50), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("workspace_id", "id"), sa.UniqueConstraint("workspace_id", "card_id"),
            sa.ForeignKeyConstraint(["workspace_id", "family_id"], ["pcm_product_families.workspace_id", "pcm_product_families.id"]),
            sa.ForeignKeyConstraint(["workspace_id", "card_id"], ["saas_cards.workspace_id", "saas_cards.id"]))
        op.create_index("ix_pcm_product_variants_workspace_id", "pcm_product_variants", ["workspace_id"])
        op.create_index("ix_pcm_product_variants_family_id", "pcm_product_variants", ["family_id"])
    if not sa.inspect(bind).has_table("pcm_stock_balances"):
        op.create_table("pcm_stock_balances", *common(),
            sa.Column("warehouse_id", sa.String(32), nullable=False), sa.Column("variant_id", sa.String(32), nullable=False),
            sa.Column("available_quantity", sa.Integer(), nullable=False), sa.Column("reserved_quantity", sa.Integer(), nullable=False),
            sa.UniqueConstraint("workspace_id", "warehouse_id", "variant_id"), warehouse_fk(), variant_fk(),
            sa.CheckConstraint("available_quantity >= 0 AND reserved_quantity >= 0 AND available_quantity + reserved_quantity <= 1000000000", name="ck_inventory_nonnegative"))
        op.create_index("ix_pcm_stock_balances_workspace_id", "pcm_stock_balances", ["workspace_id"])
        op.create_index("ix_pcm_stock_balances_variant_id", "pcm_stock_balances", ["variant_id"])
    if not sa.inspect(bind).has_table("pcm_stock_reservations"):
        op.create_table("pcm_stock_reservations", *common(),
            sa.Column("warehouse_id", sa.String(32), nullable=False), sa.Column("variant_id", sa.String(32), nullable=False),
            sa.Column("source", sa.String(32), nullable=False), sa.Column("order_id", sa.String(100), nullable=False),
            sa.Column("order_line_id", sa.String(100), nullable=False), sa.Column("quantity", sa.Integer(), nullable=False),
            sa.Column("hold_seconds", sa.Integer(), nullable=False), sa.Column("status", sa.String(16), nullable=False),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("workspace_id", "id"),
            sa.UniqueConstraint("workspace_id", "source", "order_id", "order_line_id", "warehouse_id", "variant_id", name="uq_stock_reservation_external_line"),
            warehouse_fk(), variant_fk(),
            sa.CheckConstraint("quantity BETWEEN 1 AND 1000000000 AND hold_seconds BETWEEN 60 AND 604800", name="ck_stock_reservation_quantity"),
            sa.CheckConstraint("status IN ('active','fulfilled','cancelled','expired','returned')", name="ck_stock_reservation_status"))
        op.create_index("ix_pcm_stock_reservations_workspace_id", "pcm_stock_reservations", ["workspace_id"])
        op.create_index("ix_stock_reservation_expiry", "pcm_stock_reservations", ["status", "expires_at"])
    if not sa.inspect(bind).has_table("pcm_stock_ledgers"):
        op.create_table("pcm_stock_ledgers", *common(),
            sa.Column("warehouse_id", sa.String(32), nullable=False), sa.Column("variant_id", sa.String(32), nullable=False),
            sa.Column("reservation_id", sa.String(32)), sa.Column("change_type", sa.String(16), nullable=False),
            sa.Column("operation_key", sa.String(128), nullable=False), sa.Column("fingerprint", sa.String(64), nullable=False),
            sa.Column("available_delta", sa.Integer(), nullable=False), sa.Column("reserved_delta", sa.Integer(), nullable=False),
            sa.Column("available_after", sa.Integer(), nullable=False), sa.Column("reserved_after", sa.Integer(), nullable=False),
            sa.Column("actor_id", sa.String(32)), sa.Column("notes", sa.String(1000), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("workspace_id", "operation_key"), warehouse_fk(), variant_fk(),
            sa.ForeignKeyConstraint(["workspace_id", "reservation_id"], ["pcm_stock_reservations.workspace_id", "pcm_stock_reservations.id"]),
            sa.CheckConstraint("change_type IN ('import','reserve','release','ship','return')", name="ck_stock_ledger_type"),
            sa.CheckConstraint("available_after >= 0 AND reserved_after >= 0 AND available_after + reserved_after <= 1000000000", name="ck_stock_ledger_balance"))
        op.create_index("ix_stock_ledger_timeline", "pcm_stock_ledgers", ["workspace_id", "created_at", "id"])


def downgrade():
    # Never silently destroy operational stock history on a rollback.
    bind = op.get_bind()
    for name in ("pcm_stock_ledgers", "pcm_stock_reservations", "pcm_stock_balances", "pcm_product_variants", "pcm_product_families", "pcm_warehouses"):
        if bind.execute(sa.text("SELECT COUNT(*) FROM " + name)).scalar_one():
            raise RuntimeError("Inventory is not empty; restore a verified backup instead of dropping stock history")
    for name in ("pcm_stock_ledgers", "pcm_stock_reservations", "pcm_stock_balances", "pcm_product_variants", "pcm_product_families", "pcm_warehouses"):
        op.drop_table(name)
    op.drop_index("uq_cards_workspace_id", table_name="saas_cards")
