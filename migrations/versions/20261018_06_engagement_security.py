"""Phase 2: achievements and durable workspace security recovery."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261018_06"
down_revision = "20261018_05"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    inspector = lambda: sa.inspect(connection)
    columns = {item["name"] for item in inspector().get_columns("saas_workspaces")}
    for name, kind in (("security_locked_at", sa.DateTime()), ("security_incident_id", sa.String(32))):
        if name not in columns:
            op.add_column("saas_workspaces", sa.Column(name, kind))
    if "severity" not in {item["name"] for item in inspector().get_columns("saas_sync_logs")}:
        op.add_column("saas_sync_logs", sa.Column("severity", sa.String(16)))
    if "staged_result" not in {item["name"] for item in inspector().get_columns("saas_batch_items")}:
        op.add_column("saas_batch_items", sa.Column("staged_result", sa.JSON()))
    def workspace():
        return sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False)
    def user():
        return sa.Column("user_id", sa.String(32), sa.ForeignKey("saas_users.id", ondelete="CASCADE"), nullable=False)
    def identifier():
        return sa.Column("id", sa.String(32), primary_key=True)
    if not inspector().has_table("pcm_user_preferences"):
        op.create_table("pcm_user_preferences", sa.Column("user_id", sa.String(32), sa.ForeignKey("saas_users.id", ondelete="CASCADE"), primary_key=True),
                        sa.Column("leaderboard_opt_in", sa.Boolean(), nullable=False), sa.Column("mascot_enabled", sa.Boolean(), nullable=False))
    definitions = {
        "pcm_activity_events": ([identifier(), workspace(), user(), sa.Column("metric", sa.String(40), nullable=False),
            sa.Column("event_key", sa.String(64), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False), sa.UniqueConstraint("workspace_id", "metric", "event_key")], ["workspace_id", "user_id"]),
        "pcm_activity_counters": ([identifier(), workspace(), user(), sa.Column("metric", sa.String(40), nullable=False),
            sa.Column("value", sa.Integer(), nullable=False), sa.UniqueConstraint("workspace_id", "user_id", "metric")], ["workspace_id", "user_id"]),
        "pcm_earned_achievements": ([identifier(), workspace(), user(), sa.Column("achievement_id", sa.String(64), nullable=False),
            sa.Column("earned_at", sa.DateTime(), nullable=False), sa.UniqueConstraint("workspace_id", "user_id", "achievement_id")], ["workspace_id", "user_id"]),
        "pcm_workspace_protection": ([sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("totp_secret_encrypted", sa.Text()), sa.Column("pending_secret_encrypted", sa.Text()), sa.Column("pending_expires_at", sa.DateTime()),
            sa.Column("last_totp_step", sa.Integer(), nullable=False), sa.Column("recovery_hashes", JSONB() if connection.dialect.name == "postgresql" else sa.JSON(), nullable=False),
            sa.Column("telegram_chat_id", sa.String(30), nullable=False)], []),
        "pcm_security_incidents": ([identifier(), workspace(), sa.Column("reason", sa.String(80), nullable=False), sa.Column("actor_id", sa.String(32)),
            sa.Column("token_digest", sa.String(128), nullable=False), sa.Column("token_expires_at", sa.DateTime(), nullable=False), sa.Column("locked_at", sa.DateTime(), nullable=False),
            sa.Column("unlocked_at", sa.DateTime()), sa.Column("unlocked_by", sa.String(32)), sa.Column("attempts", sa.Integer(), nullable=False)], ["workspace_id"]),
        "pcm_security_notifications": ([identifier(), sa.Column("incident_id", sa.String(32), sa.ForeignKey("pcm_security_incidents.id", ondelete="CASCADE"), nullable=False),
            sa.Column("channel", sa.String(16), nullable=False), sa.Column("recipient", sa.String(320), nullable=False), sa.Column("payload_encrypted", sa.Text()),
            sa.Column("status", sa.String(16), nullable=False), sa.Column("attempts", sa.Integer(), nullable=False), sa.Column("next_attempt_at", sa.DateTime(), nullable=False),
            sa.Column("claimed_at", sa.DateTime()), sa.Column("claim_id", sa.String(32)), sa.Column("message", sa.String(250), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("sent_at", sa.DateTime())], ["incident_id", "next_attempt_at"]),
    }
    for name, (fields, indexes) in definitions.items():
        if not inspector().has_table(name):
            op.create_table(name, *fields)
            for field in indexes:
                op.create_index("ix_" + name + "_" + field, name, [field])


def downgrade():
    if op.get_bind().execute(sa.text("SELECT id FROM saas_workspaces WHERE security_locked_at IS NOT NULL LIMIT 1")).first():
        raise RuntimeError("Resolve active security incidents before removing workspace protection")
    for name in ("pcm_security_notifications", "pcm_security_incidents", "pcm_workspace_protection", "pcm_earned_achievements", "pcm_activity_counters", "pcm_activity_events", "pcm_user_preferences"):
        op.drop_table(name)
    with op.batch_alter_table("saas_sync_logs") as batch:
        batch.drop_column("severity")
    with op.batch_alter_table("saas_batch_items") as batch:
        batch.drop_column("staged_result")
    with op.batch_alter_table("saas_workspaces") as batch:
        batch.drop_column("security_locked_at")
        batch.drop_column("security_incident_id")
