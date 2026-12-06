"""PCM product documents, trash, role seats and audit trail; preserve existing data."""
from uuid import uuid4

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, JSONB

revision = "20261018_05"
down_revision = "20261018_04"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    postgres = connection.dialect.name == "postgresql"
    document = JSONB() if postgres else sa.JSON()
    inspect = lambda: sa.inspect(connection)
    columns = {item["name"] for item in inspect().get_columns("saas_cards")}
    for name, kind, default in (("translations", document, "'{}'"), ("marketplaces", document, "'{}'"),
                                 ("seo_tags", ARRAY(sa.Text()) if postgres else sa.JSON(), "'{}'::text[]" if postgres else "'[]'")):
        if name not in columns:
            op.add_column("saas_cards", sa.Column(name, kind, nullable=False, server_default=sa.text(default)))
    for name, kind in (("deleted_at", sa.DateTime()), ("deleted_by", sa.String(32))):
        if name not in columns:
            op.add_column("saas_cards", sa.Column(name, kind))
    if "updated_at" not in columns:
        op.add_column("saas_cards", sa.Column("updated_at", sa.DateTime(), nullable=True))
        connection.execute(sa.text("UPDATE saas_cards SET updated_at=created_at"))
        with op.batch_alter_table("saas_cards") as batch:
            batch.alter_column("updated_at", existing_type=sa.DateTime(), nullable=False, server_default=sa.func.current_timestamp())
    if postgres:
        op.alter_column("saas_cards", "attributes", existing_type=sa.JSON(), type_=JSONB(), postgresql_using="attributes::jsonb")
        for field in ("attributes", "translations", "marketplaces"):
            op.execute(sa.text(f"CREATE INDEX IF NOT EXISTS ix_pcm_{field}_gin ON saas_cards USING gin ({field})"))
    if "ix_saas_cards_deleted_at" not in {item["name"] for item in inspect().get_indexes("saas_cards")}:
        op.create_index("ix_saas_cards_deleted_at", "saas_cards", ["deleted_at"])

    columns = {item["name"] for item in inspect().get_columns("saas_workspaces")}
    for name in ("extra_manager_seats", "extra_worker_seats"):
        if name not in columns:
            op.add_column("saas_workspaces", sa.Column(name, sa.Integer(), nullable=False, server_default="0"))

    connection.execute(sa.text("""UPDATE saas_memberships SET role=CASE
        WHEN user_id=(SELECT owner_id FROM saas_workspaces WHERE id=workspace_id) THEN 'boss'
        WHEN role='manager' THEN 'manager' ELSE 'worker' END"""))
    # Ownership is authoritative; keep exactly one Boss, including legacy spaces
    # whose owner's membership was accidentally missing.
    for workspace_id, owner_id in connection.execute(sa.text("SELECT id, owner_id FROM saas_workspaces")):
        if not connection.execute(sa.text("SELECT id FROM saas_memberships WHERE workspace_id=:w AND user_id=:u"), {"w": workspace_id, "u": owner_id}).first():
            connection.execute(sa.text("INSERT INTO saas_memberships (id,workspace_id,user_id,role) VALUES (:id,:w,:u,'boss')"),
                               {"id": uuid4().hex, "w": workspace_id, "u": owner_id})
    if "ck_membership_role" not in {item["name"] for item in inspect().get_check_constraints("saas_memberships")}:
        with op.batch_alter_table("saas_memberships") as batch:
            batch.create_check_constraint("ck_membership_role", "role IN ('boss', 'manager', 'worker')")
    if "uq_workspace_boss" not in {item["name"] for item in inspect().get_indexes("saas_memberships")}:
        op.create_index("uq_workspace_boss", "saas_memberships", ["workspace_id"], unique=True,
                        postgresql_where=sa.text("role='boss'"), sqlite_where=sa.text("role='boss'"))

    if not inspect().has_table("audit_logs"):
        op.create_table("audit_logs", sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("entity_type", sa.String(32), nullable=False), sa.Column("entity_id", sa.String(64), nullable=False),
            sa.Column("actor_id", sa.String(32)), sa.Column("actor_label", sa.String(320), nullable=False),
            sa.Column("source", sa.String(40), nullable=False), sa.Column("action", sa.String(40), nullable=False),
            sa.Column("changes", document, nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False))
        for name in ("workspace_id", "entity_id", "created_at"):
            op.create_index("ix_audit_logs_" + name, "audit_logs", [name])
    if not inspect().has_table("pcm_team_invitations"):
        op.create_table("pcm_team_invitations", sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("email", sa.String(320), nullable=False), sa.Column("role", sa.String(16), nullable=False),
            sa.Column("token_digest", sa.String(128), nullable=False, unique=True), sa.Column("created_by", sa.String(32), nullable=False),
            sa.Column("expires_at", sa.DateTime(), nullable=False), sa.Column("accepted_at", sa.DateTime()), sa.Column("revoked_at", sa.DateTime()),
            sa.Column("created_at", sa.DateTime(), nullable=False), sa.CheckConstraint("role IN ('manager', 'worker')", name="ck_invitation_role"))
        op.create_index("ix_pcm_team_invitations_workspace_id", "pcm_team_invitations", ["workspace_id"])
    if not inspect().has_table("pcm_seat_requests"):
        op.create_table("pcm_seat_requests", sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(32), nullable=False), sa.Column("role", sa.String(16), nullable=False),
            sa.Column("quantity", sa.Integer(), nullable=False), sa.Column("request_key", sa.String(64), nullable=False),
            sa.Column("status", sa.String(16), nullable=False), sa.Column("payment_reference", sa.String(200), unique=True),
            sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("fulfilled_at", sa.DateTime()),
            sa.UniqueConstraint("workspace_id", "request_key"), sa.CheckConstraint("role IN ('manager', 'worker')", name="ck_seat_request_role"),
            sa.CheckConstraint("quantity BETWEEN 1 AND 100", name="ck_seat_request_quantity"))
        op.create_index("ix_pcm_seat_requests_workspace_id", "pcm_seat_requests", ["workspace_id"])


def downgrade():
    connection = op.get_bind()
    if connection.execute(sa.text("SELECT id FROM saas_cards WHERE deleted_at IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("Restore or expire trashed products before downgrading the trash schema")
    for name in ("pcm_seat_requests", "pcm_team_invitations", "audit_logs"):
        op.drop_table(name)
    op.drop_index("uq_workspace_boss", table_name="saas_memberships")
    with op.batch_alter_table("saas_memberships") as batch:
        batch.drop_constraint("ck_membership_role", type_="check")
    connection.execute(sa.text("UPDATE saas_memberships SET role=CASE WHEN role='boss' THEN 'owner' WHEN role='worker' THEN 'member' ELSE role END"))
    with op.batch_alter_table("saas_workspaces") as batch:
        batch.drop_column("extra_manager_seats")
        batch.drop_column("extra_worker_seats")
    op.drop_index("ix_saas_cards_deleted_at", table_name="saas_cards")
    if connection.dialect.name == "postgresql":
        for field in ("attributes", "translations", "marketplaces"):
            op.drop_index("ix_pcm_" + field + "_gin", table_name="saas_cards")
        op.alter_column("saas_cards", "attributes", existing_type=JSONB(), type_=sa.JSON(), postgresql_using="attributes::json")
    with op.batch_alter_table("saas_cards") as batch:
        for name in ("translations", "marketplaces", "seo_tags", "deleted_at", "deleted_by", "updated_at"):
            batch.drop_column(name)
