"""Set a new password for someone who forgot theirs:  .venv/bin/python -m app.reset_password"""
from getpass import getpass

from sqlalchemy import text

from .auth import MIN_PASSWORD, hash_password
from .db import engine


def main() -> None:
    email = input("Email: ").strip().lower()
    password = getpass("New password: ")
    if len(password) < MIN_PASSWORD or password != getpass("Again: "):
        raise SystemExit(f"Not changed: the two must match and have at least {MIN_PASSWORD} characters.")
    with engine.begin() as c:
        uid = c.execute(text("UPDATE users SET password_hash = :p WHERE email = :e RETURNING id"),
                        {"p": hash_password(password), "e": email}).scalar()
        if not uid:
            raise SystemExit("No account with that email.")
        c.execute(text("DELETE FROM sessions WHERE user_id = :u"), {"u": uid})
    print("Password changed. That account is signed out everywhere.")


if __name__ == "__main__":
    main()
