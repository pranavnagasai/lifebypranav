"""bills and expected income, and typed payments that wait for their statement row"""
from alembic import op

revision = "0003"
down_revision = "0002"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE bills (
            id UUID PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'bill' CHECK (kind IN ('bill','income')),
            name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
            amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), category TEXT NOT NULL,
            cadence TEXT NOT NULL DEFAULT 'monthly' CHECK (cadence IN ('once','weekly','monthly','yearly')),
            due_date DATE NOT NULL,
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ)""")
    # One row per due date the owner touched. Untouched ones are worked out from the statement.
    op.execute("""
        CREATE TABLE bill_marks (
            id UUID PRIMARY KEY, bill_id UUID NOT NULL REFERENCES bills(id), due_date DATE NOT NULL,
            paid BOOLEAN NOT NULL, atm_cash BOOLEAN NOT NULL DEFAULT FALSE, tx_id UUID REFERENCES transactions(id),
            UNIQUE (bill_id, due_date),
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ)""")
    for t in ("bills", "bill_marks"):
        op.execute(f"CREATE INDEX ON {t} (rev)")
        op.execute(f"""CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON {t}
                      FOR EACH ROW EXECUTE FUNCTION touch_row()""")
    op.execute("""ALTER TABLE transactions ADD COLUMN awaiting_statement BOOLEAN NOT NULL DEFAULT FALSE,
                  ADD COLUMN merged_into UUID REFERENCES transactions(id)""")


def downgrade() -> None:
    raise NotImplementedError("Restore from a backup or Neon branch instead of dropping data.")
