# Architecture

How LIFE works **as built** (28 December 2026). [LLD.md](LLD.md) is the earlier design; where they differ, the code and this file are right.

## Shape

One web UI, shipped twice (static website and Android app via Capacitor), and one FastAPI server over Postgres. Screens read and write a database **on the device**; syncing happens in the background.

```
screens (React) ──> data/repo.ts ──> IndexedDB (Dexie "monolith") + outbox
                                           │  data/sync.ts  POST /api/sync
                                           ▼
                          FastAPI (apps/api) ──> Postgres (Neon), one schema per person
                                   └──> Binance, Zerodha Kite (read only, on demand)
```

In development, Next.js on `localhost:3000` proxies `/api/*` to FastAPI on `127.0.0.1:8000`. In production the web build is static files; Vercel rewrites `/api/*` to Render. The Android app calls the API's full address (`NEXT_PUBLIC_API_URL`).

## Where things are

### apps/web

| Path | What it holds |
|---|---|
| `app/layout.tsx` | Renders the one persistent shell. The `page.tsx` files are empty on purpose, so tabs switch without a page load |
| `app/globals.css` | All colours (black and white, `data-theme="light"` for white) |
| `src/shell/AppShell.tsx` | Sign-in gate, three sections and their sub-tabs, the one "+" button, theme |
| `src/shell/Account.tsx` | Sign in / create account screen, account sheet, sync status |
| `src/features/Planner.tsx` | List (with Saved and History), Calendar, Notes |
| `src/features/Routine.tsx` | Habits, goals, their graphs |
| `src/features/Expenses.tsx`, `AddSheet.tsx`, `Bills.tsx`, `Groups.tsx` | Money section |
| `src/features/ImportSheet.tsx` | Statement upload, preview and editing |
| `src/features/Finances.tsx` | Net worth, a card per connected app, holdings |
| `src/features/KeysSheet.tsx` | Connect screen: each person pastes their own Binance or Kite keys |
| `src/ui/` | `kit.tsx` (Card, Button, Sheet, toast), `Donut.tsx`, `LineChart.tsx` |
| `src/data/` | `db.ts` (tables), `repo.ts` (all writes), `sync.ts`, `api.ts`, `wire.ts` (money and number formats), `portfolio.ts`, `retention.ts` |
| `src/domain/` | Pure logic with no React or database; tested by `domain.test.ts` |
| `src/platform.ts` | Web vs Android: API address, token storage |
| `public/sw.js` | Lets the web app open offline. Never caches `/api/` |
| `android/` | Capacitor project |

### apps/api

| Path | What it holds |
|---|---|
| `app/main.py` | App, size limit, CORS, `/api/health` |
| `app/config.py` | Environment variables |
| `app/auth.py` | Sign-up, sign-in, sessions, `require_session` |
| `app/tenancy.py` | One Postgres schema per person |
| `app/sync.py` | The one read/write endpoint |
| `app/statements.py` | Preview, commit, duplicate and own-transfer matching |
| `app/parser.py`, `classify.py` | Statement file to rows; names and groups from narration |
| `app/brokers.py` | Binance and Kite |
| `app/keystore.py` | Each person's broker keys, encrypted |
| `app/retention.py` | What is erased, and when |
| `app/reset_password.py` | Command-line password reset |
| `migrations/versions/` | Schema, 0001 to 0005 |
| `schema.sql`, `upgrade-0004.sql` | The same, for pasting into Neon by hand |

## Endpoints

All are `POST` except where shown. "Session" means signed in.

| Path | Session | Purpose |
|---|---|---|
| `GET /api/health` | no | API and database reachable |
| `/api/auth/status` | no | Is there any account, and room for more |
| `/api/auth/signup` | no, needs invite code | `{email, password, invite_code, client}` |
| `/api/auth/login` | no | `{email, password, client}` |
| `/api/auth/logout` | yes | Ends this session |
| `/api/sync` | yes | Send changes, receive changes |
| `/api/statements/preview` | yes | Upload a file (multipart) |
| `/api/statements/{id}/commit` | yes | Save the previewed rows |
| `/api/brokers/portfolio` | yes | Your holdings from Binance and Kite |
| `/api/brokers/keys` | yes | Where your keys come from and their last 4 characters, never the keys |
| `/api/brokers/keys/save` | yes | `{broker, api_key, api_secret}` |
| `/api/brokers/keys/remove` | yes | `{broker}` |
| `/api/brokers/kite/login` | yes | Zerodha login address for your Kite app |
| `GET /api/brokers/kite/callback` | no | Zerodha returns here. Works once, within 10 minutes of the line above |

## Accounts and separation

- Creating an account needs the **invite code** (`APP_PASSCODE`). At most `MAX_USERS` (5) accounts.
- Passwords are stored as salted scrypt hashes. Sessions are random tokens, stored hashed; 30 days idle, 180 days at most. Web: HttpOnly cookie with an Origin check on writes. Android: bearer token in the Keystore.
- Five wrong passwords lock that email for 15 minutes; 30 failures in all lock everyone.
- **Each person has a Postgres schema** with the same tables: the first account uses `public` (so data from before sign-up is theirs), others get `u_<id>`. `tenancy.begin(schema)` sets `search_path` to that schema only. Every data query must run inside it. `users` and `sessions` stay in `public`.
- One sequence, `public.sync_rev`, and one advisory lock serve everyone.
- Each person connects their own Binance and Kite (see Broker keys). Broker keys in the server's environment belong to the first account and to nobody else.
- On a device, `meta.user` records whose data is stored. A different person signing in erases it first.

## Sync

1. Every write goes through `data/repo.ts`, which changes the local row and adds an `outbox` entry in one transaction.
2. `data/sync.ts` sends up to 200 entries with its `cursor` to `/api/sync`.
3. The server applies each once (`applied_mutations`), runs the erase rules, and returns every row with `rev > cursor`.
4. A refused change is replaced on the device by the server's row and shown as "A change was not saved".

Columns a device may write are listed in `CREATE` and `UPDATE` in `sync.py`; anything else is refused. Bank-supplied fields on a transaction are read-only. Delete is a soft delete (`deleted_at`).

Ids that must match across devices are built, not random: habit logs, goal logs and bill marks (`first 28 characters of the parent id + yyyymmdd`), budgets (`…-8001-…`), daily net worth (`…-8002-…`), default groups (`…-8003-…`), the Cash account (`…00000000ca54`).

## Money and dates

- Money: `NUMERIC` in Postgres, decimal **strings** on the wire, integer **paise** on the device (`data/wire.ts`). Never a float for money. Holding units and prices are plain numbers.
- Dates are `YYYY-MM-DD` strings, times `HH:MM`. The server's "today" is India time.

## Rules that decide the numbers

- Everything that goes out is spending, except a transfer between your own accounts (linked automatically by bank reference, or confirmed by you) and cash already counted at the ATM (`domain/ledger.ts`).
- Earnings leave out refunds and own transfers.
- A statement imports each bank transaction once: same file by hash; otherwise rows are paired by date, direction and amount, then bank reference, running balance or narration. Deleted rows are kept so they stay deleted.
- A payment typed in as UPI or card is replaced by its statement row (same amount, within 3 days).
- A statement whose running balance does not add up is refused whole.

## What is erased for good

| What | When |
|---|---|
| Finished tasks, unless **saved** | The day after they were finished (or after their scheduled date, if later) |
| Expenses | When dated more than a year ago. Old statement rows are not imported |

Unfinished tasks, saved tasks, habits, goals, notes and earnings are kept. The server erases during that person's sync (`retention.py`); the device applies the same rules (`domain/retention.ts`, `data/retention.ts`). Change them **in both places**. Hard deletes are not sent to devices, which is why each side applies the rule itself.

## Broker keys

- A person saves their keys in the app: **Finances → Connect**, later **Keys** on the card.
- They are stored in `public.broker_keys`, one row per person per broker, encrypted with a key derived from `KEYS_SECRET` (32+ characters, only in the server's environment). The account and broker are sealed inside, so a row copied to another account does not work.
- Keys are never sent back to a device. The app sees only where they come from and the last 4 characters.
- A Binance key is checked with Binance before it is saved; one that can trade or withdraw is refused.
- Without `KEYS_SECRET`, nothing can be saved. If it changes, saved keys are unreadable and must be entered again.
- Whoever runs the server can decrypt them, so only read-only Binance keys are accepted. A Kite key and secret plus a login can do more than read, but the app only reads.
- `broker_keys` is one shared table in `public`. It is **not** in `tenancy.TABLES`; every query on it filters by `user_id`.

## Broker data

No holdings are stored in the database. They are fetched on demand and cached on the device (`meta.portfolio`). A Binance key that can trade or withdraw is refused. Each person's Kite token lives in server memory and is lost on restart. The login carries a one-time `state` so the callback knows whose it is. Rupee value of USDT: `USDT_INR`, else Binance's own display rate, else CoinDCX, else the dollar rate.

## Stored on the device

- IndexedDB `monolith`: the synced tables, `outbox`, and `meta` (`account`, `user`, `locked`, `cursor`, `portfolio`). **Do not rename the database**: that would orphan data on people's devices.
- `localStorage`: `theme`, `sub.day`, `sub.money`, `sub.finances`.
- Android: the session token, encrypted.

## Changing the data model

1. New migration in `migrations/versions/`. If it alters a table listed in `tenancy.TABLES`, alter it in **every** schema in `users.schema_name`, not just `public`. A new table of personal data must be added to `TABLES`.
2. Update `schema.sql`.
3. `sync.py`: add the column to `CREATE` (and `UPDATE` if devices may change it).
4. `data/db.ts`: the type; for a new table or index, a new Dexie `version()` and `TABLES`.
5. `data/wire.ts` for money or number columns. A task field must also go into `setItemSaved` in `repo.ts`.
6. Tests in `apps/api/tests` and `domain.test.ts`.

## Interface conventions (from the owner)

Black and white only. Fewest clicks. Empty fields take a default that the form shows beforehand.

## Not built

PDF statements, fund NAV updates, audio notes, speech to text (dropped), bill notifications, changing your password inside the app, password reset by email.
