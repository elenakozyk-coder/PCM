"""Add Early Access beta tables and founder flags.

Revision ID: 20261204_04
Revises: 20261127_03
"""

from alembic import op
import sqlalchemy as sa

revision = "20261204_04"
down_revision = "20261127_03"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())

    if "is_founder" not in [c["name"] for c in inspector.get_columns("saas_users")]:
        op.add_column("saas_users", sa.Column("is_founder", sa.Boolean(), nullable=False, server_default=sa.false()))
    if "is_beta_assistant" not in [c["name"] for c in inspector.get_columns("saas_users")]:
        op.add_column("saas_users", sa.Column("is_beta_assistant", sa.Boolean(), nullable=False, server_default=sa.false()))

    tables = inspector.get_table_names()
    if "pcm_beta_configs" not in tables:
        op.create_table(
            "pcm_beta_configs",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("max_seats", sa.Integer(), nullable=False, server_default="7"),
            sa.Column("launched_at", sa.DateTime(), nullable=False),
            sa.Column("release_name", sa.String(100), nullable=False, server_default="PCM Early Access"),
        )
    if "pcm_beta_invite_codes" not in tables:
        op.create_table(
            "pcm_beta_invite_codes",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("code", sa.String(32), nullable=False, unique=True),
            sa.Column("note", sa.String(200), nullable=False, server_default=""),
            sa.Column("created_by_email", sa.String(320), nullable=False),
            sa.Column("used_by_email", sa.String(320)),
            sa.Column("status", sa.String(16), nullable=False, server_default="active"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("used_at", sa.DateTime()),
        )
    if "pcm_beta_access_requests" not in tables:
        op.create_table(
            "pcm_beta_access_requests",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("full_name", sa.String(120), nullable=False),
            sa.Column("contact", sa.String(320), nullable=False),
            sa.Column("comment", sa.Text(), nullable=False, server_default=""),
            sa.Column("type", sa.String(32), nullable=False, server_default="direct_request"),
            sa.Column("invited_by_email", sa.String(320)),
            sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
            sa.Column("generated_code", sa.String(32)),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
    if "pcm_beta_onboarding_surveys" not in tables:
        op.create_table(
            "pcm_beta_onboarding_surveys",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("user_id", sa.String(32), nullable=False, index=True),
            sa.Column("email", sa.String(320), nullable=False),
            sa.Column("answers_json", sa.JSON(), nullable=False, server_default="{}"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
    if "pcm_beta_feedback_reports" not in tables:
        op.create_table(
            "pcm_beta_feedback_reports",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("user_email", sa.String(320), nullable=False, server_default=""),
            sa.Column("report_type", sa.String(32), nullable=False, server_default="general"),
            sa.Column("rating", sa.Integer(), nullable=False, server_default="5"),
            sa.Column("message", sa.Text(), nullable=False),
            sa.Column("page_context", sa.String(500), nullable=False, server_default=""),
            sa.Column("status", sa.String(16), nullable=False, server_default="new"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
    if "pcm_beta_feature_votes" not in tables:
        op.create_table(
            "pcm_beta_feature_votes",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("feature_key", sa.String(100), nullable=False),
            sa.Column("user_email", sa.String(320), nullable=False),
        )


def downgrade() -> None:
    for table in (
        "pcm_beta_feature_votes",
        "pcm_beta_feedback_reports",
        "pcm_beta_onboarding_surveys",
        "pcm_beta_access_requests",
        "pcm_beta_invite_codes",
        "pcm_beta_configs",
    ):
        op.drop_table(table)
    op.drop_column("saas_users", "is_beta_assistant")
    op.drop_column("saas_users", "is_founder")
