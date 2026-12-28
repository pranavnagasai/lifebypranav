"""each person's own Binance and Kite keys, stored encrypted"""
from alembic import op

revision = "0005"
down_revision = "0004"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE broker_keys (
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            broker TEXT NOT NULL CHECK (broker IN ('binance','kite')),
            secret TEXT NOT NULL, hint TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (user_id, broker))""")


def downgrade() -> None:
    raise NotImplementedError("Restore from a backup or Neon branch instead of dropping data.")
