# Notes for coding agents

LIFE: a personal routine, money and planning app. `apps/web` (Next.js static export, also the Android app) and `apps/api` (FastAPI, Postgres on Neon).

Read before changing anything:

1. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it works, where things are, how to change the data model.
2. [docs/DEBUGGING.md](docs/DEBUGGING.md): run, test, common failures.
3. [docs/DEPLOY.md](docs/DEPLOY.md): Render, Vercel, APK.

Rules that are easy to break:

- Never print or commit `apps/api/.env`. The bank statements in the root are private.
- Every data query runs inside `tenancy.begin(user.schema)`. A plain connection would read the first account's data.
- A schema change applies to every person's schema, not only `public`. Ask the owner before changing the live database.
- Broker keys live encrypted in `public.broker_keys` (`app/keystore.py`). Never log them or send them to a device; filter every query by `user_id`.
- Writes on the web go through `src/data/repo.ts`, never straight to Dexie tables.
- Money is integer paise on the device, strings on the wire, `NUMERIC` in the database.
- The erase rules live in two places: `app/retention.py` and `src/domain/retention.ts`.
- UI: black and white only, fewest clicks, visible defaults.
- Next.js rules for this version: [apps/web/AGENTS.md](apps/web/AGENTS.md).
