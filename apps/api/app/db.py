from sqlalchemy import Connection, create_engine, text

from .config import driver_url, settings

# prepare_threshold=None: Neon's pooler runs in transaction mode, where server-side
# prepared statements are not safe. pool_pre_ping: Neon closes idle connections.
engine = create_engine(
    driver_url(settings.database_url),
    pool_pre_ping=True,
    pool_size=3,
    max_overflow=2,
    connect_args={"prepare_threshold": None},
)


def lock_writes(c: Connection) -> None:
    """One writer at a time, so `rev` values commit in order and a sync cursor
    can never skip a row. Released automatically at commit or rollback."""
    c.execute(text("SELECT pg_advisory_xact_lock(727001)"))
