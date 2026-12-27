"""add order_change_requests.old_song_title / old_artist (что было в заказе при заявке на замену)

Revision ID: d1e5a8b3c7f2
Revises: c9e4f2a7b1d3
Create Date: 2026-12-28 00:00:00

"""
from alembic import op
import sqlalchemy as sa


revision = "d1e5a8b3c7f2"
down_revision = "c9e4f2a7b1d3"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("order_change_requests", sa.Column("old_song_title", sa.String(length=500), nullable=True))
    op.add_column("order_change_requests", sa.Column("old_artist", sa.String(length=500), nullable=True))


def downgrade():
    op.drop_column("order_change_requests", "old_artist")
    op.drop_column("order_change_requests", "old_song_title")
