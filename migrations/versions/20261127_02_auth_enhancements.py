"""auth_enhancements_email_verified_apple_sub_password_strength

Revision ID: 20261127_02
Revises: 20261127_01
Create Date: 2026-11-27

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = '20261127_02'
down_revision = '20261127_01'
branch_labels = None
depends_on = None


def user_columns():
    return (
        sa.Column('apple_sub', sa.String(255)),
        sa.Column('email_verified', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('email_verified_at', sa.DateTime()),
        sa.Column('password_strength', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('last_password_change', sa.DateTime()),
        sa.Column('failed_login_attempts', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('locked_until', sa.DateTime()),
    )


MEMBERSHIPS = 'saas_memberships'
TEAM_ROLES = "role IN ('admin', 'manager', 'content_editor', 'packer', 'viewer')"
ROLE_CONSTRAINTS = (
    (MEMBERSHIPS, 'ck_membership_role', "role IN ('owner', 'admin', 'manager', 'content_editor', 'packer', 'viewer')", "role IN ('boss', 'manager', 'worker')"),
    ('pcm_team_invitations', 'ck_invitation_role', TEAM_ROLES, "role IN ('manager', 'worker')"),
    ('pcm_seat_requests', 'ck_seat_request_role', TEAM_ROLES, "role IN ('manager', 'worker')"),
)


def change_roles(table, constraint, condition, mapping):
    bind = op.get_bind()
    checks = sa.inspect(bind).get_check_constraints(table)
    if any(check['name'] == constraint for check in checks):
        with op.batch_alter_table(table) as batch:
            batch.drop_constraint(constraint, type_='check')

    roles = sa.table(table, sa.column('role', sa.String()))
    bind.execute(roles.update().where(roles.c.role.in_(mapping)).values(
        role=sa.case(mapping, value=roles.c.role, else_=roles.c.role),
    ))
    with op.batch_alter_table(table) as batch:
        batch.create_check_constraint(constraint, condition)


def switch_owner_index(previous, role):
    indexes = {index['name'] for index in sa.inspect(op.get_bind()).get_indexes(MEMBERSHIPS)}
    if previous in indexes:
        op.drop_index(previous, table_name=MEMBERSHIPS)
    current = f'uq_workspace_{role}'
    if current not in indexes:
        condition = sa.text(f"role = '{role}'")
        op.create_index(current, MEMBERSHIPS, ['workspace_id'], unique=True,
                        sqlite_where=condition, postgresql_where=condition)


def upgrade() -> None:
    schema = sa.inspect(op.get_bind())
    present = {column['name'] for column in schema.get_columns('saas_users')}
    for column in user_columns():
        if column.name not in present:
            op.add_column('saas_users', column)
    if 'apple_sub' not in present:
        op.create_index('ix_saas_users_apple_sub', 'saas_users', ['apple_sub'], unique=True)

    if not any(check['name'] == 'ck_users_password_strength' for check in schema.get_check_constraints('saas_users')):
        with op.batch_alter_table('saas_users') as batch:
            batch.create_check_constraint('ck_users_password_strength', 'password_strength BETWEEN 0 AND 4')

    if 'worker_config' not in {column['name'] for column in schema.get_columns(MEMBERSHIPS)}:
        op.add_column(MEMBERSHIPS, sa.Column('worker_config', sa.JSON(), nullable=False, server_default='{}'))

    for table, constraint, current, _ in ROLE_CONSTRAINTS:
        change_roles(table, constraint, current, {'boss': 'owner', 'worker': 'packer'})
    switch_owner_index('uq_workspace_boss', 'owner')


def downgrade() -> None:
    mapping = {'owner': 'boss', 'admin': 'manager', 'content_editor': 'worker', 'packer': 'worker', 'viewer': 'worker'}
    for table, constraint, _, previous in ROLE_CONSTRAINTS:
        change_roles(table, constraint, previous, mapping)
    switch_owner_index('uq_workspace_owner', 'boss')
    op.drop_column(MEMBERSHIPS, 'worker_config')

    schema = sa.inspect(op.get_bind())
    if 'ix_saas_users_apple_sub' in {index['name'] for index in schema.get_indexes('saas_users')}:
        op.drop_index('ix_saas_users_apple_sub', 'saas_users')
    with op.batch_alter_table('saas_users') as batch:
        batch.drop_constraint('ck_users_password_strength', type_='check')
        for column in reversed(user_columns()):
            batch.drop_column(column.name)
