"""customisable groups, goal history, and when a planner item was finished"""
from alembic import op

revision = "0002"
down_revision = "0001"

# (kind, name, words that sort a bank row into this group). Checked in this order.
DEFAULTS = [
    ("expense", "Food", "swiggy, zomato, restaurant, cafe, coffee, hotel, food, foods, bakery, biryani, tiffin, dominos, kfc"),
    ("expense", "Groceries", "zepto, blinkit, bigbasket, instamart, dmart, grocer, kirana, supermarket, super market, milk"),
    ("expense", "Petrol", "petrol, diesel, fuel, filling station, indian oil, indianoil, iocl, bpcl, hpcl, bharat petroleum, hindustan petroleum"),
    ("expense", "Transit", "uber, ola, rapido, irctc, metro, fastag, parking, redbus"),
    ("expense", "Shopping", "amazon, flipkart, myntra, ajio, meesho, nykaa, decathlon"),
    ("expense", "Bills", "electric, power, airtel, jio, vodafone, recharge, broadband, gas, insurance, rent, netflix, spotify"),
    ("expense", "Health", "pharmacy, medical, hospital, clinic, apollo, medplus, pharmeasy"),
    ("expense", "Investments", "zerodha, binance, groww, mutual fund, coindcx, sip"),
    ("expense", "Cash", "atm, cash wdl, atm wdl, cash withdrawal"),
    ("expense", "Fees", "chrg, chrgs, charge, gst, penalty, annual fee"),
    ("expense", "Other", ""),
    ("income", "Refunds", "rev.of, reversal, refund, cashback"),
    ("income", "Salary", "salary, payroll"),
    ("income", "Interest", "interest, int.pd, int pd"),
    ("income", "Other income", ""),
]


def seed_sql() -> str:
    # Fixed ids, so the copy each device starts with is the same row, not a duplicate.
    rows = ",\n".join(f"('00000000-0000-4000-8003-{i:012d}', '{k}', '{n}', '{w}', {i})" for i, (k, n, w) in enumerate(DEFAULTS, 1))
    return f"INSERT INTO categories (id, kind, name, keywords, sort) VALUES\n{rows}"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE categories (
            id UUID PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('expense','income')),
            name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
            keywords TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 1000,
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ)""")
    op.execute("CREATE INDEX ON categories (rev)")
    op.execute("""CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON categories
                  FOR EACH ROW EXECUTE FUNCTION touch_row()""")
    op.execute(seed_sql())
    op.execute("""
        CREATE TABLE goal_logs (
            id UUID PRIMARY KEY, goal_id UUID NOT NULL REFERENCES goals(id), log_date DATE NOT NULL,
            value NUMERIC(14,2) NOT NULL, UNIQUE (goal_id, log_date),
            rev BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL, deleted_at TIMESTAMPTZ)""")
    op.execute("CREATE INDEX ON goal_logs (rev)")
    op.execute("""CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON goal_logs
                  FOR EACH ROW EXECUTE FUNCTION touch_row()""")
    # Each goal's graph starts from its value today. The id matches the one a device would make for that day.
    op.execute("""INSERT INTO goal_logs (id, goal_id, log_date, value)
                  SELECT (left(id::text, 28) || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYYMMDD'))::uuid,
                         id, (now() AT TIME ZONE 'Asia/Kolkata')::date, current
                  FROM goals WHERE deleted_at IS NULL""")
    op.execute("ALTER TABLE planner_items ADD COLUMN done_at TIMESTAMPTZ")
    op.execute("UPDATE planner_items SET done_at = updated_at WHERE is_done")
    # Rows already imported: money in gets an earnings group, petrol leaves Transit. Rows you edited are kept.
    op.execute("""UPDATE transactions SET category = CASE WHEN flow = 'refund' THEN 'Refunds' ELSE 'Other income' END
                  WHERE direction = 'credit' AND NOT is_reviewed""")
    op.execute("""UPDATE transactions SET category = 'Petrol'
                  WHERE direction = 'debit' AND NOT is_reviewed AND category = 'Transit' AND raw_narration ~* 'petrol|fuel'""")


def downgrade() -> None:
    raise NotImplementedError("Restore from a backup or Neon branch instead of dropping data.")
