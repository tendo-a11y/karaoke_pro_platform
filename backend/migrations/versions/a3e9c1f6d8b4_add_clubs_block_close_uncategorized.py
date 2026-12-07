"""add clubs.block_close_uncategorized (не закрывать вечер, пока есть песни без категории)

Revision ID: a3e9c1f6d8b4
Revises: e8a1c4d7b2f5
Create Date: 2026-12-07 12:00:00
"""
from alembic import op
import sqlalchemy as sa


revision = 'a3e9c1f6d8b4'
down_revision = 'e8a1c4d7b2f5'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('clubs', schema=None) as batch_op:
        batch_op.add_column(sa.Column('block_close_uncategorized', sa.Boolean(), nullable=True))


def downgrade():
    with op.batch_alter_table('clubs', schema=None) as batch_op:
        batch_op.drop_column('block_close_uncategorized')
