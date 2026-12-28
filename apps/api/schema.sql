-- LIFE tables. Paste all of this into Neon > SQL Editor and run it once, on an empty database.
-- Generated from migrations/versions (0001 to 0005). All or nothing: an error leaves nothing behind.
BEGIN;

CREATE SEQUENCE sync_rev;

CREATE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.rev := nextval('sync_rev'); NEW.updated_at := now(); RETURN NEW; END $$;

CREATE TABLE routines (
    id UUID PRIMARY KEY, 
    title TEXT NOT NULL, time_of_day TIME,
    cadence TEXT NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily','weekly','monthly')),
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON routines (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON routines
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE routine_logs (
    id UUID PRIMARY KEY, 
    routine_id UUID NOT NULL REFERENCES routines(id), log_date DATE NOT NULL,
    done BOOLEAN NOT NULL DEFAULT TRUE, UNIQUE (routine_id, log_date),
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON routine_logs (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON routine_logs
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE goals (
    id UUID PRIMARY KEY, 
    title TEXT NOT NULL, horizon TEXT NOT NULL CHECK (horizon IN ('week','year')),
    unit TEXT, target NUMERIC(14,2) NOT NULL CHECK (target > 0),
    current NUMERIC(14,2) NOT NULL DEFAULT 0,
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON goals (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON goals
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE planner_items (
    id UUID PRIMARY KEY, 
    title TEXT NOT NULL, description TEXT, scheduled_date DATE, scheduled_time TIME,
    duration_min INTEGER CHECK (duration_min > 0), is_done BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (scheduled_time IS NULL OR scheduled_date IS NOT NULL),
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON planner_items (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON planner_items
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE notes (
    id UUID PRIMARY KEY, title TEXT, body_md TEXT NOT NULL DEFAULT '',
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON notes (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON notes
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE accounts (
    id UUID PRIMARY KEY, 
    name TEXT NOT NULL, bank TEXT NOT NULL CHECK (bank IN ('SBI','AXIS','CASH')),
    last4 TEXT, last_balance NUMERIC(14,2), balance_as_of DATE,
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON accounts (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON accounts
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE budgets (
    id UUID PRIMARY KEY, month DATE NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON budgets (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON budgets
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE transactions (
    id UUID PRIMARY KEY, 
    account_id UUID NOT NULL REFERENCES accounts(id), tx_date DATE NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('debit','credit')),
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    raw_narration TEXT NOT NULL, merchant TEXT, bank_ref TEXT, balance_after NUMERIC(14,2),
    occurrence_no INTEGER, tx_hash TEXT UNIQUE, stmt_seq INTEGER,
    source TEXT NOT NULL CHECK (source IN ('statement','manual')),
    flow TEXT NOT NULL CHECK (flow IN ('expense','income','refund','cash_detail')),
    category TEXT NOT NULL DEFAULT 'Other', user_note TEXT,
    is_reviewed BOOLEAN NOT NULL DEFAULT FALSE, location_label TEXT,
    CHECK (source = 'manual' OR tx_hash IS NOT NULL),
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON transactions (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON transactions
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE transaction_links (
    id UUID PRIMARY KEY, 
    out_tx_id UUID REFERENCES transactions(id), in_tx_id UUID REFERENCES transactions(id),
    status TEXT NOT NULL CHECK (status IN ('auto','suggested','confirmed','rejected')),
    matched_by TEXT NOT NULL,
    CHECK (out_tx_id IS NOT NULL OR in_tx_id IS NOT NULL),
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON transaction_links (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON transaction_links
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE holdings (
    id UUID PRIMARY KEY, 
    asset_class TEXT NOT NULL CHECK (asset_class IN ('mf','stock','crypto')),
    name TEXT NOT NULL, units NUMERIC(20,8) NOT NULL CHECK (units >= 0),
    avg_price NUMERIC(16,4), current_price NUMERIC(16,4) NOT NULL CHECK (current_price >= 0),
    prev_price NUMERIC(16,4), price_as_of DATE,
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON holdings (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON holdings
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE net_worth_daily (
    id UUID PRIMARY KEY, 
    snapshot_date DATE NOT NULL UNIQUE, mf_inr NUMERIC(14,2) NOT NULL,
    stocks_inr NUMERIC(14,2) NOT NULL, crypto_inr NUMERIC(14,2) NOT NULL,
    rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON net_worth_daily (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON net_worth_daily
    FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE INDEX ON planner_items (scheduled_date);

CREATE INDEX ON transactions (account_id, tx_date);

CREATE UNIQUE INDEX ON transaction_links (out_tx_id)
    WHERE status IN ('auto','confirmed') AND deleted_at IS NULL;

CREATE UNIQUE INDEX ON transaction_links (in_tx_id)
    WHERE status IN ('auto','confirmed') AND deleted_at IS NULL;

CREATE TABLE statement_imports (
    id UUID PRIMARY KEY, account_id UUID REFERENCES accounts(id), bank TEXT NOT NULL,
    file_sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('preview','committed')),
    parsed JSONB, result JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE UNIQUE INDEX ON statement_imports (file_sha256) WHERE status = 'committed';

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, client TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE TABLE applied_mutations (
    mutation_id UUID PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL, CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num));

CREATE TABLE categories (
            id UUID PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('expense','income')),
            name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
            keywords TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 1000,
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON categories (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON categories
                  FOR EACH ROW EXECUTE FUNCTION touch_row();

INSERT INTO categories (id, kind, name, keywords, sort) VALUES
('00000000-0000-4000-8003-000000000001', 'expense', 'Food', 'swiggy, zomato, restaurant, cafe, coffee, hotel, food, foods, bakery, biryani, tiffin, dominos, kfc', 1),
('00000000-0000-4000-8003-000000000002', 'expense', 'Groceries', 'zepto, blinkit, bigbasket, instamart, dmart, grocer, kirana, supermarket, super market, milk', 2),
('00000000-0000-4000-8003-000000000003', 'expense', 'Petrol', 'petrol, diesel, fuel, filling station, indian oil, indianoil, iocl, bpcl, hpcl, bharat petroleum, hindustan petroleum', 3),
('00000000-0000-4000-8003-000000000004', 'expense', 'Transit', 'uber, ola, rapido, irctc, metro, fastag, parking, redbus', 4),
('00000000-0000-4000-8003-000000000005', 'expense', 'Shopping', 'amazon, flipkart, myntra, ajio, meesho, nykaa, decathlon', 5),
('00000000-0000-4000-8003-000000000006', 'expense', 'Bills', 'electric, power, airtel, jio, vodafone, recharge, broadband, gas, insurance, rent, netflix, spotify', 6),
('00000000-0000-4000-8003-000000000007', 'expense', 'Health', 'pharmacy, medical, hospital, clinic, apollo, medplus, pharmeasy', 7),
('00000000-0000-4000-8003-000000000008', 'expense', 'Investments', 'zerodha, binance, groww, mutual fund, coindcx, sip', 8),
('00000000-0000-4000-8003-000000000009', 'expense', 'Cash', 'atm, cash wdl, atm wdl, cash withdrawal', 9),
('00000000-0000-4000-8003-000000000010', 'expense', 'Fees', 'chrg, chrgs, charge, gst, penalty, annual fee', 10),
('00000000-0000-4000-8003-000000000011', 'expense', 'Other', '', 11),
('00000000-0000-4000-8003-000000000012', 'income', 'Refunds', 'rev.of, reversal, refund, cashback', 12),
('00000000-0000-4000-8003-000000000013', 'income', 'Salary', 'salary, payroll', 13),
('00000000-0000-4000-8003-000000000014', 'income', 'Interest', 'interest, int.pd, int pd', 14),
('00000000-0000-4000-8003-000000000015', 'income', 'Other income', '', 15);

CREATE TABLE goal_logs (
            id UUID PRIMARY KEY, goal_id UUID NOT NULL REFERENCES goals(id), log_date DATE NOT NULL,
            value NUMERIC(14,2) NOT NULL, UNIQUE (goal_id, log_date),
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON goal_logs (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON goal_logs
                  FOR EACH ROW EXECUTE FUNCTION touch_row();

INSERT INTO goal_logs (id, goal_id, log_date, value)
                  SELECT (left(id::text, 28) || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYYMMDD'))::uuid,
                         id, (now() AT TIME ZONE 'Asia/Kolkata')::date, current
                  FROM goals WHERE deleted_at IS NULL;

ALTER TABLE planner_items ADD COLUMN done_at TIMESTAMPTZ;

UPDATE planner_items SET done_at = updated_at WHERE is_done;

UPDATE transactions SET category = CASE WHEN flow = 'refund' THEN 'Refunds' ELSE 'Other income' END
                  WHERE direction = 'credit' AND NOT is_reviewed;

UPDATE transactions SET category = 'Petrol'
                  WHERE direction = 'debit' AND NOT is_reviewed AND category = 'Transit' AND raw_narration ~* 'petrol|fuel';

CREATE TABLE bills (
            id UUID PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'bill' CHECK (kind IN ('bill','income')),
            name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
            amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), category TEXT NOT NULL,
            cadence TEXT NOT NULL DEFAULT 'monthly' CHECK (cadence IN ('once','weekly','monthly','yearly')),
            due_date DATE NOT NULL,
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE TABLE bill_marks (
            id UUID PRIMARY KEY, bill_id UUID NOT NULL REFERENCES bills(id), due_date DATE NOT NULL,
            paid BOOLEAN NOT NULL, atm_cash BOOLEAN NOT NULL DEFAULT FALSE, tx_id UUID REFERENCES transactions(id),
            UNIQUE (bill_id, due_date),
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ);

CREATE INDEX ON bills (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON bills
                      FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE INDEX ON bill_marks (rev);

CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON bill_marks
                      FOR EACH ROW EXECUTE FUNCTION touch_row();

ALTER TABLE transactions ADD COLUMN awaiting_statement BOOLEAN NOT NULL DEFAULT FALSE,
                  ADD COLUMN merged_into UUID REFERENCES transactions(id);

INSERT INTO alembic_version (version_num) VALUES ('0003');

-- 0004: sign-up, separate data per person, saved tasks

CREATE TABLE users (
    id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    schema_name TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());

DELETE FROM sessions;
ALTER TABLE sessions ADD COLUMN user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE planner_items ADD COLUMN saved BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.rev := nextval('public.sync_rev'); NEW.updated_at := now(); RETURN NEW; END $$;

UPDATE alembic_version SET version_num = '0004' WHERE version_num = '0003';

-- 0005: each person's own Binance and Kite keys, stored encrypted
CREATE TABLE broker_keys (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    broker TEXT NOT NULL CHECK (broker IN ('binance','kite')),
    secret TEXT NOT NULL, hint TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, broker));

UPDATE alembic_version SET version_num = '0005' WHERE version_num = '0004';

COMMIT;
