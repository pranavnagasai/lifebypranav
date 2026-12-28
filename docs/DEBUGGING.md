# Debugging

Read [ARCHITECTURE.md](ARCHITECTURE.md) first.

## Rules

- `apps/api/.env` holds database strings and broker keys. Never print it, paste it or commit it.
- The `.xls`/`.xlsx` files in the project root are real bank statements. Do not quote names or account numbers from them.
- The database is real. Reading is fine; ask the owner before changing its schema or deleting rows.
- Do not rename the IndexedDB `monolith` or the Android id `os.monolith.app`.
- Next.js here is newer than you may expect: read `apps/web/node_modules/next/dist/docs/` before changing its code.

## Run

```bash
cd apps/api && .venv/bin/alembic upgrade head && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

```bash
cd apps/web && npm run dev
```

With `APP_ENV=local`, the API's pages are at `http://127.0.0.1:8000/docs`. The API does not reload itself: restart it after a change.

## Test

```bash
cd apps/web && npm test && npm run typecheck
```

API tests **erase their database**, and refuse one whose name lacks `test`. Use an empty throwaway UTF-8 database (local Postgres or a separate Neon database), never the live one:

```bash
cd apps/api && TEST_DATABASE_URL=postgresql://USER:PASSWORD@HOST/life_test .venv/bin/python -m pytest -q
```

| File | Covers |
|---|---|
| `apps/api/tests/test_api.py` | Accounts and separation, sync, statements, transfers, erase rules |
| `apps/api/tests/test_brokers.py` | Binance and Kite against a fake service |
| `apps/web/src/domain/domain.test.ts` | Dates, quick add, bills, money, streaks, erase rules |

## Symptom → where to look

| What you see | Likely cause |
|---|---|
| "Cannot reach the server." | API not running; on Vercel, the `rewrites` entry is missing; on Android, built without `NEXT_PUBLIC_API_URL` |
| 403 "Origin not allowed." | The address in the browser is not listed exactly in `ALLOWED_ORIGINS` |
| "Wrong invite code." | It is `APP_PASSCODE` on that server, not a password |
| 429 "Too many attempts" | Sign-in limit, held in memory. Wait 15 minutes or restart the API |
| Signed in, then asked again at once | A secure cookie over plain http (`APP_ENV` should be `local` on your Mac); or two local servers on `localhost` sharing one cookie name, even on different ports |
| `/api/...` answers 308 or 307 | A trailing slash was added. `skipTrailingSlashRedirect` in `next.config.ts` must stay |
| 411 "Content-Length required." | A POST arrived without it (a proxy or a hand-made request) |
| 503 from `/api/health` | Database unreachable |
| "A change was not saved: …" | Refused mutation. The API log says `mutation rejected table= op= kind=`. Often a column missing from `sync.py`'s lists |
| `relation "…" does not exist` for one person only | A migration changed `public` but not their `u_…` schema |
| A task vanished | Finished on an earlier day and not saved: erased by design (`retention.py`) |
| An old expense vanished, or a statement says rows were "left out" | Older than a year: by design |
| A second account sees no Binance/Kite data | Each person saves their own keys: **Finances → Connect** |
| "The server needs KEYS_SECRET before it can store keys." | `KEYS_SECRET` is missing or shorter than 32 characters; restart the API after adding it |
| "Your saved keys can no longer be read." | `KEYS_SECRET` changed, or this server has a different value than the one that saved them |
| A change is on one device but not another | Check the account is the same, then `outbox` and `meta.cursor` in IndexedDB. Deleting `meta.cursor` re-reads everything |
| Forgot a password | `cd apps/api && .venv/bin/python -m app.reset_password` |
| Statement refused | The error code from `parser.py`: `needs_password`, `wrong_password`, `unsupported` (PDF), `no_table`, `unknown_bank`, `no_account`, `bad_row`, `balance_mismatch`, `too_large`, `unreadable` |
| Kite: "Log in" again | Token expires each morning, and is lost when the API restarts |
| "Start the Kite login from the app." | Callback opened twice, after 10 minutes, or after a restart |
| Binance `unsafe_key` | The key can trade or move money; make a read-only one |
| Binance total differs from the Binance app | Read the rate line and warnings on its card ("Not included, money in: …") |
| Pie slices invisible | The colour variables must be in `@theme static` |

## Looking inside

- Device data: browser developer tools → Application → IndexedDB → `monolith`.
- Database: every person's rows are in their own schema. Find it with `SELECT email, schema_name FROM users;`, then query `u_…​.transactions` (or `public.transactions` for the first account).

## Never verified on real data or services

SBI's real statement format; Kite with a real account; the Render and Vercel deployment; the Android build.
