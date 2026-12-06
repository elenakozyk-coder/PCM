"""Durable Prom reverse-import cursors and hourly XML snapshots."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261021_08"
down_revision = "20261018_07"
branch_labels = None
depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    document = JSONB() if op.get_bind().dialect.name == "postgresql" else sa.JSON()
    if not inspector.has_table("pcm_prom_imports"):
        op.create_table("pcm_prom_imports", sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(32), nullable=False), sa.Column("request_key", sa.String(64), nullable=False), sa.Column("credential_hash", sa.String(64), nullable=False),
            sa.Column("status", sa.String(16), nullable=False), sa.Column("last_id", sa.String(32)),
            *[sa.Column(name, sa.Integer(), nullable=False) for name in ("scanned", "created", "skipped", "errors", "pages", "failures")],
            sa.Column("message", sa.Text(), nullable=False), sa.Column("claim_id", sa.String(32)), sa.Column("claimed_at", sa.DateTime()),
            sa.Column("next_attempt", sa.DateTime(), nullable=False), sa.Column("pending_page", document),
            sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("finished_at", sa.DateTime()), sa.UniqueConstraint("workspace_id", "request_key"))
        for field in ("workspace_id", "status", "next_attempt"):
            op.create_index("ix_pcm_prom_imports_" + field, "pcm_prom_imports", [field])
    if not inspector.has_table("pcm_xml_feeds"):
        op.create_table("pcm_xml_feeds", sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("workspace_id", sa.String(32), sa.ForeignKey("saas_workspaces.id", ondelete="CASCADE"), nullable=False),
            sa.Column("destination", sa.String(16), nullable=False), sa.Column("currency", sa.String(3), nullable=False), sa.Column("enabled", sa.Boolean(), nullable=False),
            sa.Column("token_hash", sa.String(64), nullable=False), sa.Column("token_encrypted", sa.Text(), nullable=False),
            sa.Column("revision", sa.Integer(), nullable=False), sa.Column("snapshot_revision", sa.Integer()), sa.Column("body_gzip", sa.LargeBinary()),
            sa.Column("etag", sa.String(64)), sa.Column("summary", document, nullable=False),
            sa.Column("generated_at", sa.DateTime()), sa.Column("next_refresh_at", sa.DateTime(), nullable=False),
            sa.Column("message", sa.Text(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False), sa.UniqueConstraint("workspace_id", "destination"))
        for field in ("workspace_id", "next_refresh_at"):
            op.create_index("ix_pcm_xml_feeds_" + field, "pcm_xml_feeds", [field])
    if not inspector.has_table("pcm_xml_feed_images"):
        op.create_table("pcm_xml_feed_images", sa.Column("feed_id", sa.String(32), sa.ForeignKey("pcm_xml_feeds.id", ondelete="CASCADE"), primary_key=True), sa.Column("source_id", sa.String(64), primary_key=True))
    if "ix_saas_cards_workspace_prom" not in {index["name"] for index in inspector.get_indexes("saas_cards")}:
        op.create_index("ix_saas_cards_workspace_prom", "saas_cards", ["workspace_id", "prom_product_id"])


def downgrade():
    op.drop_index("ix_saas_cards_workspace_prom", table_name="saas_cards")
    op.drop_table("pcm_xml_feed_images")
    op.drop_table("pcm_xml_feeds")
    op.drop_table("pcm_prom_imports")
