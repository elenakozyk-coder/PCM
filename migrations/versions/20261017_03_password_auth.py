"""Password credentials and the user's default workspace, preserving memberships."""
from alembic import op
import sqlalchemy as sa

revision = "20261017_03"
down_revision = "20261017_02"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    inspector = sa.inspect(connection)
    columns = {column["name"] for column in inspector.get_columns("saas_users")}
    # Fresh local create_all may already include these fields.
    with op.batch_alter_table("saas_users") as batch:
        if "full_name" not in columns:
            batch.alter_column("name", new_column_name="full_name", existing_type=sa.String(120), existing_nullable=False)
        if "hashed_password" not in columns:
            batch.add_column(sa.Column("hashed_password", sa.String(255), nullable=True))
        if "account_type" not in columns:
            batch.add_column(sa.Column("account_type", sa.String(16), server_default="FOP", nullable=False))
        if "workspace_id" not in columns:
            batch.add_column(sa.Column("workspace_id", sa.String(32), nullable=True))
            batch.create_foreign_key("fk_saas_users_workspace_id", "saas_workspaces", ["workspace_id"], ["id"], ondelete="SET NULL")
            batch.create_index("ix_saas_users_workspace_id", ["workspace_id"])
        if "is_active" not in columns:
            batch.add_column(sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False))
    # Select an existing member workspace, preferring an owned space. Never invent
    # a membership or attach someone else's catalog while migrating old accounts.
    users = connection.execute(sa.text("SELECT id FROM saas_users WHERE workspace_id IS NULL")).scalars().all()
    for user_id in users:
        workspace = connection.execute(sa.text("""
            SELECT w.id, w.account_type FROM saas_workspaces w
            JOIN saas_memberships m ON m.workspace_id=w.id
            WHERE m.user_id=:user_id
            ORDER BY CASE WHEN w.owner_id=:user_id THEN 0 ELSE 1 END, w.created_at, w.id
            LIMIT 1
        """), {"user_id": user_id}).first()
        if workspace:
            connection.execute(sa.text("UPDATE saas_users SET workspace_id=:workspace_id, account_type=:account_type WHERE id=:user_id"),
                               {"user_id": user_id, "workspace_id": workspace.id, "account_type": workspace.account_type})


def downgrade():
    with op.batch_alter_table("saas_users") as batch:
        batch.drop_constraint("fk_saas_users_workspace_id", type_="foreignkey")
        batch.drop_index("ix_saas_users_workspace_id")
        for column in ("workspace_id", "hashed_password", "account_type", "is_active"):
            batch.drop_column(column)
        batch.alter_column("full_name", new_column_name="name", existing_type=sa.String(120), existing_nullable=False)
