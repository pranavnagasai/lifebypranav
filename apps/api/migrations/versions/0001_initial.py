"""initial schema"""
from alembic import op

revision = "0001"
down_revision = None

SYNCED = {
    "routines": """
        title TEXT NOT NULL, time_of_day TIME,
        cadence TEXT NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily','weekly','monthly'))""",
    "routine_logs": """
        routine_id UUID NOT NULL REFERENCES routines(id), log_date DATE NOT NULL,
        done BOOLEAN NOT NULL DEFAULT TRUE, UNIQUE (routine_id, log_date)""",
    "goals": """
        title TEXT NOT NULL, horizon TEXT NOT NULL CHECK (horizon IN ('week','year')),
        unit TEXT, target NUMERIC(14,2) NOT NULL CHECK (target > 0),
        current NUMERIC(14,2) NOT NULL DEFAULT 0""",
    "planner_items": """
        title TEXT NOT NULL, description TEXT, scheduled_date DATE, scheduled_time TIME,
        duration_min INTEGER CHECK (duration_min > 0), is_done BOOLEAN NOT NULL DEFAULT FALSE,
        CHECK (scheduled_time IS NULL OR scheduled_date IS NOT NULL)""",
    "notes": "title TEXT, body_md TEXT NOT NULL DEFAULT ''",
    "accounts": """
        name TEXT NOT NULL, bank TEXT NOT NULL CHECK (bank IN ('SBI','AXIS','CASH')),
        last4 TEXT, last_balance NUMERIC(14,2), balance_as_of DATE""",
    "budgets": "month DATE NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0)",
    "transactions": """
        account_id UUID NOT NULL REFERENCES accounts(id), tx_date DATE NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('debit','credit')),
        amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
        raw_narration TEXT NOT NULL, merchant TEXT, bank_ref TEXT, balance_after NUMERIC(14,2),
        occurrence_no INTEGER, tx_hash TEXT UNIQUE, stmt_seq INTEGER,
        source TEXT NOT NULL CHECK (source IN ('statement','manual')),
        flow TEXT NOT NULL CHECK (flow IN ('expense','income','refund','cash_detail')),
        category TEXT NOT NULL DEFAULT 'Other', user_note TEXT,
        is_reviewed BOOLEAN NOT NULL DEFAULT FALSE, location_label TEXT,
        CHECK (source = 'manual' OR tx_hash IS NOT NULL)""",
    "transaction_links": """
        out_tx_id UUID REFERENCES transactions(id), in_tx_id UUID REFERENCES transactions(id),
        status TEXT NOT NULL CHECK (status IN ('auto','suggested','confirmed','rejected')),
        matched_by TEXT NOT NULL,
        CHECK (out_tx_id IS NOT NULL OR in_tx_id IS NOT NULL)""",
    "holdings": """
        asset_class TEXT NOT NULL CHECK (asset_class IN ('mf','stock','crypto')),
        name TEXT NOT NULL, units NUMERIC(20,8) NOT NULL CHECK (units >= 0),
        avg_price NUMERIC(16,4), current_price NUMERIC(16,4) NOT NULL CHECK (current_price >= 0),
        prev_price NUMERIC(16,4), price_as_of DATE""",
    "net_worth_daily": """
        snapshot_date DATE NOT NULL UNIQUE, mf_inr NUMERIC(14,2) NOT NULL,
        stocks_inr NUMERIC(14,2) NOT NULL, crypto_inr NUMERIC(14,2) NOT NULL""",
}


def upgrade() -> None:
    op.execute("CREATE SEQUENCE sync_rev")
    op.execute("""
        CREATE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.rev := nextval('sync_rev'); NEW.updated_at := now(); RETURN NEW; END $$""")
    for name, cols in SYNCED.items():
        op.execute(f"""
            CREATE TABLE {name} (
                id UUID PRIMARY KEY, {cols},
                rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ)""")
        op.execute(f"CREATE INDEX ON {name} (rev)")
        op.execute(f"""CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON {name}
                       FOR EACH ROW EXECUTE FUNCTION touch_row()""")
    op.execute("CREATE INDEX ON planner_items (scheduled_date)")
    op.execute("CREATE INDEX ON transactions (account_id, tx_date)")
    # A transaction can be on one side of at most one live transfer.
    for side in ("out_tx_id", "in_tx_id"):
        op.execute(f"""CREATE UNIQUE INDEX ON transaction_links ({side})
                       WHERE status IN ('auto','confirmed') AND deleted_at IS NULL""")
    op.execute("""
        CREATE TABLE statement_imports (
            id UUID PRIMARY KEY, account_id UUID REFERENCES accounts(id), bank TEXT NOT NULL,
            file_sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('preview','committed')),
            parsed JSONB, result JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now())""")
    op.execute("""CREATE UNIQUE INDEX ON statement_imports (file_sha256) WHERE status = 'committed'""")
    op.execute("""
        CREATE TABLE sessions (
            token_hash TEXT PRIMARY KEY, client TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now())""")
    op.execute("""
        CREATE TABLE applied_mutations (
            mutation_id UUID PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())""")


def downgrade() -> None:
    raise NotImplementedError("Restore from a backup or Neon branch instead of dropping data.")
