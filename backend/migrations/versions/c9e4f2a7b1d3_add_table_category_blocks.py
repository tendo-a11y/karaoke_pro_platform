"""add table_category_blocks (категории, запрещённые гостям конкретного стола на вечер)

Revision ID: c9e4f2a7b1d3
Revises: a7c3e9f1b2d4
Create Date: 2026-12-24 00:00:00

"""
from alembic import op
import sqlalchemy as sa


revision = "c9e4f2a7b1d3"
down_revision = "a7c3e9f1b2d4"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "table_category_blocks",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("club_id", sa.Integer(), sa.ForeignKey("clubs.club_id"), nullable=False),
        sa.Column("table_no", sa.Integer(), nullable=False),
        sa.Column("service_id", sa.Integer(), sa.ForeignKey("services.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("club_id", "table_no", "service_id", name="uq_table_category_block"),
    )
    op.create_index("ix_table_category_blocks_club_id", "table_category_blocks", ["club_id"])


def downgrade():
    op.drop_index("ix_table_category_blocks_club_id", table_name="table_category_blocks")
    op.drop_table("table_category_blocks")
