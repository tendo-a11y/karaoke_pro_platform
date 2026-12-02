"""add clubs.stats_blocks (какие блоки статистики показывать клубу)

Revision ID: e8a1c4d7b2f5
Revises: b8d4f1a6c2e9
Create Date: 2026-12-02 12:00:00
"""
from alembic import op
import sqlalchemy as sa


revision = 'e8a1c4d7b2f5'
down_revision = 'b8d4f1a6c2e9'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('clubs', schema=None) as batch_op:
        batch_op.add_column(sa.Column('stats_blocks', sa.Text(), nullable=True))


def downgrade():
    with op.batch_alter_table('clubs', schema=None) as batch_op:
        batch_op.drop_column('stats_blocks')
