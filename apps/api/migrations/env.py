from alembic import context
from sqlalchemy import create_engine

from app.config import driver_url, settings

engine = create_engine(driver_url(settings.database_url_direct or settings.database_url))
with engine.connect() as connection:
    context.configure(connection=connection)
    with context.begin_transaction():
        context.run_migrations()
