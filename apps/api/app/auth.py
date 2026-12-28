"""Sign-up and sign-in for a few people, with opaque server-side sessions.

Creating an account needs the invite code (APP_PASSCODE), so strangers cannot.
Web uses an HttpOnly cookie. Android uses a bearer token held in the Keystore.
"""
import hashlib
import hmac
import re
import secrets
import threading
import time
from dataclasses import dataclass
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from .config import settings
from .db import engine, lock_writes
from .tenancy import create_schema

router = APIRouter(prefix="/api/auth")
COOKIE = "id" if settings.is_local else "__Host-id"
IDLE, ABSOLUTE = "30 days", "180 days"
MAX_FAILURES, MAX_FAILURES_ALL, WINDOW = 5, 30, 15 * 60
MIN_PASSWORD = 8
_failures: dict[str, list[float]] = {}  # per email, plus one entry for the invite code
_guard = threading.Lock()


@dataclass
class User:
    id: str
    email: str
    schema: str
    token: str

    @property
    def owner(self) -> bool:
        """The first account: it holds the original data and the server's broker keys."""
        return self.schema == "public"

    def public(self) -> dict:
        return {"id": self.id, "email": self.email, "owner": self.owner}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    key = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=5, maxmem=2**26, dklen=32)
    return f"scrypt${salt.hex()}${key.hex()}"


def _matches(password: str, stored: str) -> bool:
    salt = bytes.fromhex(stored.split("$")[1])
    return hmac.compare_digest(hash_password(password, salt), stored)


_NOBODY = hash_password(secrets.token_urlsafe(16))  # checked for unknown emails, so both take as long


def _limit(key: str) -> None:
    now = time.monotonic()
    for k in list(_failures):
        _failures[k] = [t for t in _failures[k] if now - t < WINDOW]
        if not _failures[k]:
            del _failures[k]
    if len(_failures.get(key, [])) >= MAX_FAILURES or sum(map(len, _failures.values())) >= MAX_FAILURES_ALL:
        raise HTTPException(429, "Too many attempts. Try again in 15 minutes.")


def _failed(key: str) -> None:
    _failures.setdefault(key, []).append(time.monotonic())


class Credentials(BaseModel):
    email: str = Field(max_length=200)
    password: str = Field(max_length=200)
    client: str = Field(pattern="^(web|android)$")


class SignUp(Credentials):
    invite_code: str = Field(max_length=200)


def _start(response: Response, user_id: str, email: str, schema: str, client: str) -> dict:
    token = secrets.token_urlsafe(32)
    with engine.begin() as c:
        c.execute(text("DELETE FROM sessions WHERE last_seen_at < now() - CAST(:i AS interval)"), {"i": IDLE})
        c.execute(text("INSERT INTO sessions (token_hash, client, user_id) VALUES (:h, :c, :u)"),
                  {"h": _hash(token), "c": client, "u": user_id})
    user = User(user_id, email, schema, token).public()
    if client == "android":
        return {"token": token, "user": user}
    response.set_cookie(COOKIE, token, max_age=30 * 86400, httponly=True, samesite="lax",
                        secure=not settings.is_local, path="/")
    return {"user": user}


@router.post("/status")
def status():
    """What the sign-in screen needs: whether to offer "Create account"."""
    with engine.connect() as c:
        n = c.execute(text("SELECT count(*) FROM users")).scalar()
    return {"any": n > 0, "open": n < settings.max_users}


@router.post("/signup")
def signup(body: SignUp, request: Request, response: Response):
    check_origin(request)
    with _guard:
        _limit("invite")
        if not hmac.compare_digest(body.invite_code.encode(), settings.app_passcode.encode()):
            _failed("invite")
            raise HTTPException(403, "Wrong invite code.")
    email = body.email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(422, "Enter a valid email address.")
    if len(body.password) < MIN_PASSWORD:
        raise HTTPException(422, f"Use a password of at least {MIN_PASSWORD} characters.")
    hashed = hash_password(body.password)
    with engine.begin() as c:
        lock_writes(c)  # two sign-ups at once must not both become the first account
        if c.execute(text("SELECT 1 FROM users WHERE email = :e"), {"e": email}).first():
            raise HTTPException(409, "That email already has an account. Sign in instead.")
        n = c.execute(text("SELECT count(*) FROM users")).scalar()
        if n >= settings.max_users:
            raise HTTPException(403, f"All {settings.max_users} accounts are taken.")
        uid = uuid4()
        schema = "public" if n == 0 else f"u_{uid.hex}"
        c.execute(text("INSERT INTO users (id, email, password_hash, schema_name) VALUES (:i, :e, :p, :s)"),
                  {"i": uid, "e": email, "p": hashed, "s": schema})
        if n:
            create_schema(c, schema)
    return _start(response, str(uid), email, schema, body.client)


@router.post("/login")
def login(body: Credentials, request: Request, response: Response):
    check_origin(request)
    email = body.email.strip().lower()
    with _guard:
        _limit(email)
        with engine.connect() as c:
            row = c.execute(text("SELECT id, password_hash, schema_name FROM users WHERE email = :e"), {"e": email}).first()
        if not _matches(body.password, row.password_hash if row else _NOBODY) or not row:
            _failed(email)
            raise HTTPException(401, "Wrong email or password.")
        _failures.pop(email, None)
    return _start(response, str(row.id), email, row.schema_name, body.client)


def check_origin(request: Request) -> None:
    """CSRF defence for cookie requests: browsers always send Origin on writes."""
    if request.method not in ("GET", "HEAD") and request.headers.get("origin") not in settings.origins:
        raise HTTPException(403, "Origin not allowed.")


def _token(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    if header.startswith("Bearer "):
        return header[7:]
    token = request.cookies.get(COOKIE)
    if token:
        check_origin(request)
    return token


def require_session(request: Request) -> User:
    token = _token(request)
    if token:
        with engine.begin() as c:
            row = c.execute(text("""
                UPDATE sessions s SET last_seen_at = now() FROM users u
                WHERE s.token_hash = :h AND u.id = s.user_id AND s.last_seen_at > now() - CAST(:i AS interval)
                  AND s.created_at > now() - CAST(:a AS interval)
                RETURNING u.id, u.email, u.schema_name"""),
                {"h": _hash(token), "i": IDLE, "a": ABSOLUTE}).first()
        if row:
            return User(str(row.id), row.email, row.schema_name, token)
    raise HTTPException(401, "Sign in again.")


@router.post("/logout")
def logout(response: Response, user: User = Depends(require_session)):
    with engine.begin() as c:
        c.execute(text("DELETE FROM sessions WHERE token_hash = :h"), {"h": _hash(user.token)})
    response.delete_cookie(COOKIE, path="/", httponly=True, samesite="lax", secure=not settings.is_local)
    return {"ok": True}
