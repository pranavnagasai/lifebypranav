# LIFE

Web and Android app from one UI (`apps/web`), FastAPI backend (`apps/api`), Neon Postgres.

[How it works](docs/ARCHITECTURE.md) · [Debugging](docs/DEBUGGING.md) · [Deploying and the APK](docs/DEPLOY.md) · [Moving to another laptop](docs/NEW-LAPTOP.md) · [Original design](docs/LLD.md)

## Run locally

**1. Database.** In Neon, create a project (Singapore is the closest region to India), then a branch named `dev`. Open **Connect** and copy two strings into `apps/api/.env`:

| Line in `.env` | In Neon's Connect window |
|---|---|
| `DATABASE_URL` | Connection pooling **on** (host contains `-pooler`) |
| `DATABASE_URL_DIRECT` | Connection pooling **off** |

`APP_PASSCODE` in the same file is the **invite code**: the app asks for it once, when an account is created. A random one is already there; change it if you like (12+ characters).

To create the tables by hand, run all of [apps/api/schema.sql](apps/api/schema.sql) once in Neon's SQL Editor. Otherwise the `alembic upgrade head` command below creates them, and it also upgrades an existing database.

**2. API** (first terminal)

```bash
cd apps/api && .venv/bin/alembic upgrade head && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

**3. Web** (second terminal), then open http://localhost:3000 and choose **Create account**

```bash
cd apps/web && npm run dev
```

Fresh checkout: `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt` in `apps/api`, and `npm ci` in `apps/web`.

## Accounts

Up to 5 people (`MAX_USERS`), each with separate data. The first account owns whatever was entered before sign-up existed, and is the only one that can use broker keys kept in `apps/api/.env`. Everyone else saves their own in the app. Forgotten password: `cd apps/api && .venv/bin/python -m app.reset_password`.

Finished tasks are **erased** the next day unless you save them (the bookmark on a task). Expenses are erased once they are a year old. Neither can be undone from the app.

## Kite and Binance (optional, read-only)

Each person pastes their own keys in the app: **Finances → Connect**. They are stored encrypted, which needs `KEYS_SECRET` in `apps/api/.env`. The first account may instead put its keys in that file; they are read on the next refresh, with no restart.

| Lines in `.env` | Where to get them |
|---|---|
| `BINANCE_API_KEY`, `BINANCE_API_SECRET` | Binance → API Management. Tick **only** “Enable Reading”; the app refuses a key that can trade or withdraw. |
| `KITE_API_KEY`, `KITE_API_SECRET` | developers.kite.trade → create an app (the free Personal type). Redirect URL: `http://127.0.0.1:8000/api/brokers/kite/callback` |

Zerodha ends the login every morning, so **Finances → Log in** is needed once a day, on this Mac while the API runs locally. Crypto is valued at the rupee rate the Binance app shows (CoinDCX's price, then the US dollar rate, if that cannot be read); set `USDT_INR` to use your own rate.

## Android

Needs Android Studio. With a phone connected by USB (debugging on) or an emulator running:

```bash
cd apps/web && NEXT_PUBLIC_API_URL=http://localhost:8000 npm run android:sync
```

```bash
adb reverse tcp:8000 tcp:8000
```

Then open `apps/web/android` in Android Studio and press Run. `adb reverse` lets the phone reach the API on this Mac. Plain HTTP is allowed only to localhost and only in debug builds.

## Tests

```bash
cd apps/web && npm test
```

API tests erase their database, so they refuse any database whose name does not contain `test`:

```bash
cd apps/api && TEST_DATABASE_URL=postgresql://.../monolith_test .venv/bin/python -m pytest -q
```
