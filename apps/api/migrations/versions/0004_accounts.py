"""sign-up for a few people, each with their own data, and saved tasks"""
from alembic import op

revision = "0004"
down_revision = "0003"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE users (
            id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
            schema_name TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())""")
    # Old sessions belong to nobody: everyone signs in again.
    op.execute("DELETE FROM sessions")
    op.execute("ALTER TABLE sessions ADD COLUMN user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE")
    op.execute("ALTER TABLE planner_items ADD COLUMN saved BOOLEAN NOT NULL DEFAULT FALSE")
    # One revision counter for everyone, named in full because each person's search_path differs.
    op.execute("""
        CREATE OR REPLACE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.rev := nextval('public.sync_rev'); NEW.updated_at := now(); RETURN NEW; END $$""")


def downgrade() -> None:
    raise NotImplementedError("Restore from a backup or Neon branch instead of dropping data.")
