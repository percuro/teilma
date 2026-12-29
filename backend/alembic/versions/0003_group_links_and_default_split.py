"""A link into the group for everybody, and how the group usually divides.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-29 18:00:00.000000

Only adds: a group made before divides equally and has no link until an admin makes one.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0003'
down_revision: Union[str, Sequence[str], None] = '0002'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Added in place: nearly every table refers to this one, so it is never built again
    op.add_column('groups', sa.Column('default_split', sa.Text(), nullable=True))
    op.create_table('group_links',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('group_id', sa.Integer(), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('token_sealed', sa.Text(), nullable=False),
    sa.Column('created_by', sa.Integer(), nullable=False),
    sa.Column('expires_at', sa.DateTime(), nullable=False),
    sa.Column('uses', sa.Integer(), server_default='0', nullable=False),
    sa.Column('created_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ),
    sa.ForeignKeyConstraint(['group_id'], ['groups.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('group_links', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_group_links_group_id'), ['group_id'], unique=True)
        batch_op.create_index(batch_op.f('ix_group_links_token_hash'), ['token_hash'], unique=True)
    with op.batch_alter_table('oidc_login_states', schema=None) as batch_op:
        batch_op.add_column(sa.Column('group_link_id', sa.Integer(), nullable=True))
        batch_op.create_foreign_key(
            'fk_oidc_login_states_group_link_id', 'group_links', ['group_link_id'], ['id'], ondelete='CASCADE'
        )


def downgrade() -> None:
    with op.batch_alter_table('oidc_login_states', schema=None) as batch_op:
        batch_op.drop_constraint('fk_oidc_login_states_group_link_id', type_='foreignkey')
        batch_op.drop_column('group_link_id')
    with op.batch_alter_table('group_links', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_group_links_token_hash'))
        batch_op.drop_index(batch_op.f('ix_group_links_group_id'))
    op.drop_table('group_links')
    op.drop_column('groups', 'default_split')
