"""Keep pending invitation links encrypted and support owner transfers."""

from alembic import op
import sqlalchemy as sa

revision = "20261212_02"
down_revision = "20261212_01"
branch_labels = None
depends_on = None


def upgrade():
    schema = sa.inspect(op.get_bind())
    columns = {column["name"] for column in schema.get_columns("pcm_team_invitations")}
    constraint = next(item for item in schema.get_check_constraints("pcm_team_invitations") if item["name"] == "ck_invitation_role")
    supports_owner = "'owner'" in constraint["sqltext"]
    if supports_owner and "encrypted_token" in columns:
        return
    with op.batch_alter_table("pcm_team_invitations") as table:
        if not supports_owner:
            table.drop_constraint("ck_invitation_role", type_="check")
            table.create_check_constraint("ck_invitation_role", "role IN ('owner', 'admin', 'manager', 'content_editor', 'packer', 'worker', 'viewer')")
        if "encrypted_token" not in columns:
            table.add_column(sa.Column("encrypted_token", sa.Text()))


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT id FROM pcm_team_invitations WHERE role = 'owner' LIMIT 1")):
        raise RuntimeError("Owner-transfer invitations must be preserved before downgrading.")
    with op.batch_alter_table("pcm_team_invitations") as table:
        table.drop_constraint("ck_invitation_role", type_="check")
        table.create_check_constraint("ck_invitation_role", "role IN ('admin', 'manager', 'content_editor', 'packer', 'worker', 'viewer')")
        table.drop_column("encrypted_token")
