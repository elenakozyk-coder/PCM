"""Workspace-scoped encrypted Prom credentials and verified product bindings."""
from alembic import op
import sqlalchemy as sa

revision = "20261017_02"
down_revision = "20261016_01"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    for table, column, datatype in (
        ("saas_workspaces", "prom_api_token_encrypted", sa.Text()),
        ("saas_cards", "prom_product_id", sa.String(32)),
    ):
        if column not in {item["name"] for item in sa.inspect(bind).get_columns(table)}:
            op.add_column(table, sa.Column(column, datatype, nullable=True))
    # Move existing ciphertext without decrypting or printing credentials.
    workspaces = sa.table("saas_workspaces", sa.column("id"), sa.column("prom_api_token_encrypted"))
    connections = sa.table("saas_connections", sa.column("workspace_id"), sa.column("destination"), sa.column("secret"))
    existing = bind.execute(sa.select(connections.c.workspace_id, connections.c.secret).where(connections.c.destination == "prom", connections.c.secret.is_not(None))).all()
    for workspace_id, secret in existing:
        bind.execute(workspaces.update().where(workspaces.c.id == workspace_id, workspaces.c.prom_api_token_encrypted.is_(None)).values(prom_api_token_encrypted=secret))
        bind.execute(connections.update().where(connections.c.workspace_id == workspace_id, connections.c.destination == "prom").values(secret=None))


def downgrade():
    bind = op.get_bind()
    workspaces = sa.table("saas_workspaces", sa.column("id"), sa.column("prom_api_token_encrypted"))
    connections = sa.table("saas_connections", sa.column("workspace_id"), sa.column("destination"), sa.column("secret"))
    for workspace_id, secret in bind.execute(sa.select(workspaces.c.id, workspaces.c.prom_api_token_encrypted).where(workspaces.c.prom_api_token_encrypted.is_not(None))).all():
        bind.execute(connections.update().where(connections.c.workspace_id == workspace_id, connections.c.destination == "prom").values(secret=secret))
    op.drop_column("saas_cards", "prom_product_id")
    op.drop_column("saas_workspaces", "prom_api_token_encrypted")
