"""Each person's data lives in its own Postgres schema, holding the same tables.

The first account owns the original `public` tables, so data from before sign-up
existed stays where it is. A request can only see the schema of its own session.

A later migration that changes one of TABLES must change it in every schema
listed in users.schema_name, not only in public.
"""
import importlib.util
import re
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import Connection, text

from .db import engine

TABLES = ("accounts", "applied_mutations", "bill_marks", "bills", "budgets", "categories", "goal_logs", "goals",
          "holdings", "net_worth_daily", "notes", "planner_items", "routine_logs", "routines", "statement_imports",
          "transaction_links", "transactions")
SCHEMA = re.compile(r"public|u_[0-9a-f]{32}")
_CATEGORIES = Path(__file__).parent.parent / "migrations" / "versions" / "0002_categories.py"


def _use(c: Connection, schema: str) -> None:
    if not SCHEMA.fullmatch(schema):
        raise ValueError("Bad schema name.")
    # Only this schema, with no "public" fallback: a missing table must fail, never read someone else's rows.
    c.execute(text("SELECT set_config('search_path', :s, true)"), {"s": schema})


@contextmanager
def begin(schema: str):
    """A transaction that sees one person's tables."""
    with engine.begin() as c:
        _use(c, schema)
        yield c


def _default_groups() -> str:
    spec = importlib.util.spec_from_file_location("categories_migration", _CATEGORIES)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.seed_sql()


def create_schema(c: Connection, schema: str) -> None:
    """Copies the shape of the original tables, never their rows. Runs in the caller's transaction."""
    if schema == "public" or not SCHEMA.fullmatch(schema):
        raise ValueError("Bad schema name.")
    _use(c, "public")
    # LIKE leaves out foreign keys and triggers, so they are read here and added again.
    keys = c.execute(text("""
        SELECT t.relname AS tbl, pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k
        JOIN pg_class t ON t.oid = k.conrelid
        WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace AND t.relname = ANY(:t)"""),
        {"t": list(TABLES)}).all()
    touched = c.execute(text("""
        SELECT t.relname FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid
        WHERE g.tgname = 'touch' AND t.relnamespace = 'public'::regnamespace""")).scalars().all()
    c.execute(text(f'CREATE SCHEMA "{schema}"'))
    for t in TABLES:
        c.execute(text(f'CREATE TABLE "{schema}".{t} (LIKE public.{t} INCLUDING ALL)'))
    _use(c, schema)
    for k in keys:
        c.execute(text(f"ALTER TABLE {k.tbl} ADD {k.definition}"))
    for t in touched:
        c.execute(text(f"CREATE TRIGGER touch BEFORE INSERT OR UPDATE ON {t} FOR EACH ROW EXECUTE FUNCTION public.touch_row()"))
    c.execute(text(_default_groups()))
