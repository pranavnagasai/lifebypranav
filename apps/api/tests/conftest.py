import os

# Tests wipe every table, so they only ever run against an explicit test database.
url = os.environ.get("TEST_DATABASE_URL", "")
assert "test" in url.rsplit("/", 1)[-1], "Set TEST_DATABASE_URL to a throwaway database whose name contains 'test'."
os.environ.update(DATABASE_URL=url, DATABASE_URL_DIRECT=url, APP_PASSCODE="test-passcode-123", APP_ENV="local", KEYS_SECRET="test-keys-secret-" + "x" * 32,
                  ALLOWED_ORIGINS="http://localhost:3000,https://localhost")

import importlib.util
from datetime import date

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import text

from app import auth, retention
from app.db import engine
from app.main import app

ORIGIN = {"Origin": "http://localhost:3000"}


@pytest.fixture(scope="session", autouse=True)
def schema():
    command.upgrade(Config("alembic.ini"), "head")


def _seed() -> str:
    spec = importlib.util.spec_from_file_location("m2", "migrations/versions/0002_categories.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.seed_sql()


@pytest.fixture(autouse=True)
def fixed_day(monkeypatch):
    """The test statements are dated around this day; without it they would age out."""
    monkeypatch.setattr(retention, "today", lambda: date(2026, 12, 28))


@pytest.fixture
def anon():
    with engine.begin() as c:
        for schema in c.execute(text(r"SELECT nspname FROM pg_namespace WHERE nspname LIKE 'u\_%'")).scalars().all():
            c.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        names = c.execute(text("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'alembic_version'")).scalars().all()
        c.execute(text("TRUNCATE " + ",".join(names) + " CASCADE"))
        c.execute(text(_seed()))
    auth._failures.clear()
    return TestClient(app, headers=ORIGIN)


@pytest.fixture
def api(anon):
    assert anon.post("/api/auth/signup", json={"email": "owner@example.com", "password": "owner-password",
                                               "invite_code": "test-passcode-123", "client": "web"}).status_code == 200
    return anon
