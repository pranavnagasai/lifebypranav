-- LIFE: upgrade an existing database to version 0004 (sign-up, separate data per person, saved tasks).
-- Paste all of this into Neon > SQL Editor and run it once. All or nothing: an error changes nothing.
-- Your existing data is not touched; the first account you create owns it. Everyone signs in again.
BEGIN;

CREATE TABLE users (
    id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    schema_name TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());

DELETE FROM sessions;
ALTER TABLE sessions ADD COLUMN user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE planner_items ADD COLUMN saved BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.rev := nextval('public.sync_rev'); NEW.updated_at := now(); RETURN NEW; END $$;

UPDATE alembic_version SET version_num = '0004' WHERE version_num = '0003';

COMMIT;
