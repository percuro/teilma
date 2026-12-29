"""The group a connection of the overview lets people into.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-29 12:00:00.000000

Only adds: keys made before let nobody in, so the column stays empty for them.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0002'
down_revision: Union[str, Sequence[str], None] = '0001'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('api_tokens', schema=None) as batch_op:
        batch_op.add_column(sa.Column('invite_group_id', sa.Integer(), nullable=True))
        batch_op.create_foreign_key(
            'fk_api_tokens_invite_group_id', 'groups', ['invite_group_id'], ['id'], ondelete='SET NULL'
        )


def downgrade() -> None:
    # A key that may invite stays: the older version leaves out the scope it does not know
    with op.batch_alter_table('api_tokens', schema=None) as batch_op:
        batch_op.drop_constraint('fk_api_tokens_invite_group_id', type_='foreignkey')
        batch_op.drop_column('invite_group_id')
