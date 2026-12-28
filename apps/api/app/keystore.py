"""Each person's own Binance and Kite keys. Encrypted before they reach the database.

KEYS_SECRET, known only to the server, encrypts them. Losing or changing it means
everyone enters their keys again. Keys are never sent back to a device.
"""
import base64
import hashlib
import json

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import text

from .config import settings
from .db import engine

BROKERS = ("binance", "kite")


def _box() -> Fernet | None:
    secret = settings.keys_secret.get_secret_value()
    if len(secret) < 32:
        return None
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(secret.encode()).digest()))


def available() -> bool:
    return _box() is not None


def save(user_id: str, broker: str, api_key: str, api_secret: str) -> None:
    box = _box()
    if box is None or broker not in BROKERS:
        raise ValueError("Keys cannot be stored.")
    # The owner and broker are sealed inside, so a row copied to another account does not work there.
    sealed = box.encrypt(json.dumps({"u": user_id, "b": broker, "k": api_key, "s": api_secret}).encode()).decode()
    with engine.begin() as c:
        c.execute(text("""INSERT INTO broker_keys (user_id, broker, secret, hint) VALUES (:u, :b, :s, :h)
                          ON CONFLICT (user_id, broker) DO UPDATE SET secret = EXCLUDED.secret, hint = EXCLUDED.hint, updated_at = now()"""),
                  {"u": user_id, "b": broker, "s": sealed, "h": api_key[-4:]})


def remove(user_id: str, broker: str) -> None:
    with engine.begin() as c:
        c.execute(text("DELETE FROM broker_keys WHERE user_id = :u AND broker = :b"), {"u": user_id, "b": broker})


def _rows(user_id: str) -> list:
    with engine.connect() as c:
        return c.execute(text("SELECT broker, secret, hint FROM broker_keys WHERE user_id = :u"), {"u": user_id}).all()


def hints(user_id: str) -> dict[str, str]:
    """The last four characters of each saved API key."""
    return {r.broker: r.hint for r in _rows(user_id)}


def load(user_id: str) -> dict[str, tuple[str, str] | None]:
    """broker -> (key, secret), or None for a saved pair that can no longer be read."""
    box, out = _box(), {}
    for r in _rows(user_id):
        out[r.broker] = None
        if box is None:
            continue
        try:
            d = json.loads(box.decrypt(r.secret.encode()))
        except (InvalidToken, ValueError):
            continue
        if d.get("u") == user_id and d.get("b") == r.broker:
            out[r.broker] = (d["k"], d["s"])
    return out
