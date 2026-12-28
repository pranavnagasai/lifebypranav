"""What is erased for good, each time a person's device syncs:

- tasks finished on an earlier day, unless saved (unfinished ones carry over);
- expenses dated more than a year ago.

The web app applies the same rules to its own copy (src/domain/retention.ts).
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import Connection, text

ZONE = "Asia/Kolkata"


def today() -> date:
    return datetime.now(ZoneInfo(ZONE)).date()


def expense_cutoff() -> date:
    """The same day last year. Expenses dated before it are erased."""
    d = today()
    try:
        return d.replace(year=d.year - 1)
    except ValueError:  # 29 February
        return d.replace(year=d.year - 1, day=28)


def recent(rows: list[dict]) -> list[dict]:
    """Statement rows worth importing: an old expense would only be erased again."""
    cutoff = expense_cutoff().isoformat()
    return [r for r in rows if r["direction"] != "debit" or r["tx_date"] >= cutoff]


def purge(c: Connection) -> None:
    c.execute(text("""DELETE FROM planner_items WHERE is_done AND NOT saved
                      AND GREATEST(scheduled_date, (COALESCE(done_at, updated_at) AT TIME ZONE :zone)::date) < :today"""),
              {"zone": ZONE, "today": today()})
    old = "SELECT id FROM transactions WHERE direction = 'debit' AND tx_date < :cutoff"
    p = {"cutoff": expense_cutoff()}
    # Money that arrived from an erased payment stays marked as your own transfer, not as earnings.
    c.execute(text(f"""DELETE FROM transaction_links WHERE out_tx_id IN ({old})
                       AND (status IN ('suggested','rejected') OR in_tx_id IS NULL)"""), p)
    c.execute(text(f"UPDATE transaction_links SET out_tx_id = NULL WHERE out_tx_id IN ({old})"), p)
    c.execute(text(f"UPDATE bill_marks SET tx_id = NULL WHERE tx_id IN ({old})"), p)
    c.execute(text(f"UPDATE transactions SET merged_into = NULL WHERE merged_into IN ({old})"), p)
    c.execute(text("DELETE FROM transactions WHERE direction = 'debit' AND tx_date < :cutoff"), p)
