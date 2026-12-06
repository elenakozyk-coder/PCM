"""worker_portal_roles_tables

Revision ID: 20261127_03
Revises: 20261127_02
Create Date: 2026-11-27

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = '20261127_03'
down_revision = '20261127_02'
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = sa.inspect(op.get_bind())
    if not schema.has_table('pcm_worker_sessions'):
        op.create_table(
            'pcm_worker_sessions',
            sa.Column('id', sa.String(64), primary_key=True),
            sa.Column('user_id', sa.String(32), sa.ForeignKey('saas_users.id', ondelete='CASCADE'), nullable=False, index=True),
            sa.Column('workspace_id', sa.String(32), sa.ForeignKey('saas_workspaces.id', ondelete='CASCADE'), nullable=False, index=True),
            sa.Column('role', sa.String(24), nullable=False),
            sa.Column('expires_at', sa.DateTime(), nullable=False),
            sa.Column('device_info', sa.JSON(), nullable=False, server_default='{}'),
            sa.Column('created_at', sa.DateTime(), nullable=False, server_default=sa.func.current_timestamp()),
        )
        op.create_index('ix_worker_sessions_user_workspace', 'pcm_worker_sessions', ['user_id', 'workspace_id'])

    if not schema.has_table('pcm_worker_actions'):
        op.create_table(
            'pcm_worker_actions',
            sa.Column('id', sa.String(32), primary_key=True),
            sa.Column('workspace_id', sa.String(32), sa.ForeignKey('saas_workspaces.id', ondelete='CASCADE'), nullable=False, index=True),
            sa.Column('user_id', sa.String(32), nullable=False, index=True),
            sa.Column('role', sa.String(24), nullable=False),
            sa.Column('action', sa.String(64), nullable=False),
            sa.Column('entity_type', sa.String(32), nullable=False),
            sa.Column('entity_id', sa.String(64), nullable=False, index=True),
            sa.Column('metadata', sa.JSON(), nullable=False, server_default='{}'),
            sa.Column('created_at', sa.DateTime(), nullable=False, server_default=sa.func.current_timestamp(), index=True),
        )
        op.create_index('ix_worker_actions_workspace_user', 'pcm_worker_actions', ['workspace_id', 'user_id'])
        op.create_index('ix_worker_actions_entity', 'pcm_worker_actions', ['entity_type', 'entity_id'])


def downgrade() -> None:
    op.drop_table('pcm_worker_actions')
    op.drop_table('pcm_worker_sessions')
