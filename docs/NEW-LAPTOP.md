# Setting up on another laptop

Your data lives in Neon (the cloud database), not on the laptop. The new laptop uses the same database, so you sign in with the same account and see the same things.

## What is in the zip

- All the code, the Android project and these guides.
- `apps/api/.env`: the database addresses, invite code and `KEYS_SECRET`. **This is private.** Move the zip by AirDrop or a USB drive, not email or a shared drive, and delete it afterwards. Finder hides files starting with a dot: press Cmd+Shift+. to see them.

Not in the zip: the bank statement spreadsheets (copy them yourself if you want them), and installed packages and build output, which the steps below recreate.

## Install once

| Tool | Version used so far | Where |
|---|---|---|
| Python | 3.14 | python.org, or `brew install python@3.14` |
| Node.js | 22 or newer | nodejs.org |
| Android Studio (only for the APK) | see [DEPLOY.md](DEPLOY.md#7-android-apk) | developer.android.com/studio |

## Set up

Unzip, then open Terminal **in the unzipped project folder**.

API:

```bash
cd apps/api && python3.14 -m venv .venv && .venv/bin/pip install -r requirements.lock.txt
```

Web (from the project folder again):

```bash
cd apps/web && npm ci
```

`npm ci` may warn that `@capacitor/cli` wants Node 24. That is expected: the Android script fetches Node 24 itself.

## Run

First terminal:

```bash
cd apps/api && .venv/bin/alembic upgrade head && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Second terminal, then open http://localhost:3000 and **sign in** (do not create a new account):

```bash
cd apps/web && npm run dev
```

## Good to know

- Keep `KEYS_SECRET` as it is. If it changes, saved broker keys have to be entered again.
- Both laptops can use the same database, but keep their code the same: starting the API upgrades the database to that copy's version.
- Anything typed on the old laptop must show **Synced** there to reach the new one.
- A coding agent should start with [AGENTS.md](../AGENTS.md).
