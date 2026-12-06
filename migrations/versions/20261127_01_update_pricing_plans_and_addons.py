"""update_pricing_plans_and_addons

Revision ID: 20261127_01
Revises: 20261126_13
Create Date: 2026-11-27

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = '20261127_01'
down_revision = '20261126_13'
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema = sa.inspect(op.get_bind())
    if 'addons' not in {column['name'] for column in schema.get_columns('pcm_billing_contracts')}:
        op.add_column('pcm_billing_contracts', sa.Column('addons', sa.JSON(), nullable=False, server_default='{}'))

    if schema.has_table('pcm_addons'):
        return
    op.create_table(
        'pcm_addons',
        sa.Column('id', sa.String(32), primary_key=True),
        sa.Column('name', sa.String(50), nullable=False, unique=True),
        sa.Column('label', sa.String(100), nullable=False),
        sa.Column('price_eur', sa.Integer(), nullable=False),
        sa.Column('description', sa.Text()),
        sa.Column('features', sa.JSON(), nullable=False, server_default='[]'),
        sa.Column('is_active', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.current_timestamp()),
    )
    
    # Insert default TTN addon
    op.execute("""
        INSERT INTO pcm_addons (id, name, label, price_eur, description, features, is_active)
        VALUES ('addon_ttn', 'TTN', 'TTN автодрук', 500, 'Автоматичне формування ТТН для Нова Пошта/Укрпошта/Meest', 
                '["Нова Пошта API", "Укрпошта API", "Meest API", "Масовий друк", "Трекінг-номери"]', true)
        ON CONFLICT (name) DO NOTHING
    """)


def downgrade() -> None:
    op.drop_table('pcm_addons')
    op.drop_column('pcm_billing_contracts', 'addons')
