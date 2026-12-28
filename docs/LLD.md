# LIFE: low-level design (Android + web)

Source: *MONOLITH OS Design Plan v2* (28 Dec 2026). Status: first local version built. Not deployed.

**Built:** all four sections for web and Android from one UI, local-first sync, Axis/SBI Excel and CSV import, duplicate protection, own-transfer matching, the Money screen (spending, bills, expected income), your own groups, deleted rows remembered with "Add back", plan history, day/week/month calendar, habit and goal graphs.
**Not built yet:** PDF import, fund NAVs, daily snapshot job, bill notifications, audio notes, Android PDF/file sharing, passkeys and device pairing (a passcode is used for now), fingerprint lock.
**Checked on real data:** one Axis `.xls` (41 rows). The second statement is password-protected and has not been opened, so SBI's real format is unverified.
"Plan §n" refers to that PDF.

**Changed 28 December 2026.** Three sections (Day, Money, Finances) with sub-tabs; Routine, List, Calendar and Notes are all under Day. Black-and-white theme with a white mode. The app opens only after passcode sign-in (the device-only mode is gone); an ended session locks it and keeps unsent changes. Kite and Binance are read on demand by `app/brokers.py` (`POST /api/brokers/portfolio`, `POST /api/brokers/kite/login`, `GET /api/brokers/kite/callback`): no new tables, the Kite token stays in server memory, holdings are cached on the device.

## 1. Approach

**One UI codebase, two deliverables, and every screen reads from a database on the device.**

- The Next.js app from the plan is built as static files. Vercel serves them for the web version.
- The Android app packages the same files with Capacitor, so screens open without a network request. Native plugins cover file sharing, microphone, secure storage and biometrics.
- Screens never wait for the API. Reads and writes hit IndexedDB; a sync engine talks to FastAPI in the background.

This is what makes the app fast. A free Render API sleeps after 15 idle minutes and takes about a minute to wake. If screens called it directly, most first opens of the day would hang.

| Option | Verdict |
|---|---|
| **Capacitor + shared Next.js UI** | **Recommended.** One set of screens, real APK, matches the plan's stack |
| React Native (Expo) for Android + Next.js for web | More native scrolling and gestures, but every screen is built twice |
| Kotlin/Compose + Next.js | Best Android feel, two languages, highest upkeep |

The risk with Capacitor is WebView scrolling and gestures on a low-end phone. Build step 2 therefore ends with a check on your actual phone, before most screens exist.

```
 Android app (Capacitor)          Web (Vercel, static files)
        \                              /
         same UI -> repositories -> IndexedDB (Dexie)
                                      |  outbox + pull
                                      v
                        FastAPI on Render  /api/sync, /api/statements, ...
                          |              |              |
                 Neon Postgres     private bucket   Kite / Binance /
                                   (audio)          AMFI NAV / STT
```

### Performance targets

Targets to test against, not measurements.

| Interaction | Target |
|---|---|
| Android cold start to usable data | < 1.5 s on a mid-range phone |
| Web repeat open to usable data | < 1 s |
| Tap to visible response (check, expand, save) | < 100 ms |
| Switching tabs | < 100 ms, scroll position kept |
| Scrolling ledger and calendar | 60 fps, no long tasks > 50 ms |
| Initial JavaScript | < 180 KB gzipped (currently about 187 KB) |

How: no chart, calendar or state library (SVG and CSS grid are enough); visited tabs stay mounted; lists over 100 rows are virtualised; fonts are self-hosted and subset (including the ₹ glyph); animate only `transform` and `opacity`.

## 2. Repository layout

```
apps/web/            Next.js, output: 'export'
  app/               (routine|expenses|finances|planner)/page.tsx, thin routes
  shell/             AppShell, TabBar (<768px), TopNav (>=768px), SyncBadge
  features/          routine/ expenses/ finances/ planner/ notes/
  ui/                Card, Row, Checkbox, Sheet, Segmented, Pill, Ring, LineChart, Heatmap
  data/              db.ts, repositories/, sync/, outbox.ts
  domain/            quickAdd.ts, streaks.ts, money.ts, dates.ts, calendarLayout.ts (pure, tested)
  platform/          files, recorder, secureStore, biometrics (web + android versions)
  android/           Capacitor project
apps/api/            FastAPI
  routers/  services/  parsers/{sbi,axis}.py  connectors/{kite,binance,amfi}.py
  models/  migrations/ (Alembic)  jobs/
```

Rule: `features/` never calls `fetch` or Capacitor directly. It uses `data/` and `platform/`.

## 3. Screens

### Design tokens

| Token | Value |
|---|---|
| Canvas / card / border | `#000000` / `#0A0A0A` / `1px #262626` |
| Text primary / secondary | `#FFFFFF` / `#A3A3A3` |
| Selected or primary action | white fill, black text |
| Fonts | Inter for text, JetBrains Mono with tabular figures for numbers |
| Phone gutter, card radius | 16px, 12px |
| Tap target / input text | at least 44px / at least 16px |

With no colour, state always needs a second cue: `+`/`-` and ▲/▼ for deltas, strike-through for done, shape for checkboxes, and patterns plus labels for ring segments.

### Shell

- Phone tab bar: `01 Routine`, `02 Spend`, `03 Worth`, `04 Plan`, with safe-area padding.
- Android back: closes an open sheet, then returns to the previous tab, then exits.
- `SyncBadge` appears only when offline, when changes are waiting, or on error.

### 01 Routine

- `HeatmapCard`: last 12 weeks on phone, tap for 365 days; full year on desktop. Level is done / scheduled for that day in four steps: none, under half, half or more, all.
- `RoutineList`: tap toggles; long-press or the row menu edits and deletes.
- Streak: consecutive *scheduled* periods completed. Today does not break a streak until the day ends. Calculated on device from logs and never stored.
- `GoalList`: progress bar with current / target.

### 02 Money

Layout follows PebblePlanner's money screen, in this app's black style.

- Header: month or week switcher, "+ Expense".
- Summary: left this month (budget if set, otherwise income received and expected, less spent and still to pay), amount per day, change from last month, Spent / Still to pay bar, statement upload.
- **Spending:** quick add (amount, what for), account pills, totals by group, ledger. A deleted row stays crossed out with "Add back" and is in no total.
- **Bills:** once, weekly, monthly or yearly. Overdue, soon, later, paid. Payments that repeat monthly are suggested.
- **Income:** expected money and what was received. Earnings leave out refunds and own transfers.
- Three columns on desktop, tabs on a phone.

Never counted twice:

- A payment typed in as "UPI or card" is merged with its statement row (same amount, within three days), keeping your name, group and reason. The preview offers "Not the same".
- A bill ticks itself when the ledger holds a matching payment: the name, with a similar amount, or the exact amount and group, from 7 days before to 10 days after the due date (2 and 3 for weekly).
- A bill you mark paid counts as spent until its statement row is matched. If the automatic match misses it, pick the payment in the bill. "Paid with ATM cash" is not counted again.

Tables added for this: `categories`, `goal_logs`, `bills`, `bill_marks`; columns `planner_items.done_at`, `transactions.awaiting_statement`, `transactions.merged_into`.

### 03 Finances

- Header value, change against the previous snapshot, 30-day line (touch to read a day).
- Collapsible Mutual Funds, Stocks and Crypto groups. Phone rows show name, value and delta; tapping reveals units, average and current price.
- Each group shows an "as of" time. Missing days are drawn as gaps, not invented values.

### 04 Plan

Segmented control: **List | Calendar | Notes**.

- **List**: today's items, then undated ones. The chevron expands description, Edit and Delete.
- **Calendar, phone**: seven-day strip (swipe for the next week, dots on days with items), anytime row, one-day hour grid, quick add above the tab bar.
- **Calendar, desktop**: seven columns, same components.
- **Notes**: list, editor with autosave, recorder, transcript, brain dump, "Sort it".

Calendar layout:

- 64px per hour; `top = startMin / 60 * 64`, `height = max(28, duration / 60 * 64)`. Blocks under about 40 minutes fall below 44px, so tapping opens a full-size sheet.
- Overlapping items share the width: group items that overlap, then place each in the first free column.
- An item crossing midnight is clipped to its start day.
- Opens scrolled to one hour before now. The now line updates each minute, and only while visible.

**Quick add** (`quickAdd.ts`, a pure function run on the device, so the preview updates as you type):

`parse(text, now) -> { title, date?, time?, durationMin?, matchedSpans }`

| Input (now = Mon 28 Dec 2026, 09:00) | Result |
|---|---|
| Dentist Tue 4pm | Tue 29 Dec, 16:00, 60 min |
| Gym tomorrow 7am for 45 min | Tue 29 Dec, 07:00, 45 min |
| Pay rent fri | Fri 1 Jan 2027, anytime |
| Call bank 6pm | today, 18:00, 60 min |
| Buy groceries | undated |

- A weekday name that matches today means today if the time is still ahead, otherwise next week.
- Brain dump and transcripts are split on new lines and commas ("and" is kept, since titles use it), run through the same parser, then shown as an editable checklist. Nothing is saved until you confirm.

## 4. Data on the device and sync

Dexie tables mirror the server tables, plus:

- `outbox`: `{ mutationId, table, rowId, op, changedFields, createdAt, attempts }`
- `meta`: sync cursor, schema version
- `blobs`: recordings waiting to upload

**Write path**: one IndexedDB transaction updates the row and appends to `outbox`. The UI updates from a live query. Sync starts about 1 s later.

**Sync**: a single call, `POST /api/sync`

```json
{ "cursor": 1841,
  "mutations": [{ "id": "uuid", "table": "planner_items", "rowId": "uuid",
                  "op": "update", "fields": { "is_done": true } }] }
```

returns `{ results: [{ id, status, error? }], changes: { table: [rows] }, cursor, hasMore }`.

- **Ids** are UUIDs generated on the device, so offline creation works.
- **Retries are safe**: applied mutation ids are stored server-side and skipped if resent.
- **Cursor**: every row has a `rev` from one Postgres sequence. Writes take an advisory transaction lock so a lower `rev` cannot commit after a higher one and be missed.
- **Conflicts**: only changed fields are sent. Edits to different fields both survive; for the same field, the last to reach the server wins.
- **Deletes** set `deleted_at`, so other devices learn about them.
- **Pull does not overwrite pending edits**: unsent mutations are re-applied over pulled rows.
- **Rejected mutation**: restore the server value and show an error with Retry. Never dropped silently.
- **Triggers**: app start, return to foreground, back online, after a write, manual refresh. Backoff 2 s to 5 min. Web Locks keep one browser tab in charge of syncing.
- **First load**: 13 months of logs and transactions, everything else in full. Older months on request.

## 5. API

| Endpoint | Purpose |
|---|---|
| `POST /api/sync` | All CRUD for routines, logs, goals, planner, notes, transactions, budgets |
| `POST /api/statements` | Upload; returns `{ importId }` (202) |
| `GET /api/statements/{id}` | Status, counts, preview rows |
| `POST /api/statements/{id}/commit` | Save the previewed rows |
| `POST /api/notes/{id}/audio` | Upload a recording, start transcription |
| `GET /api/notes/{id}/audio` | Short-lived playback URL |
| `GET /api/brokers/status` | Last sync and login state for each connector |
| `GET /api/brokers/kite/login`, `/callback` | Daily Kite login |
| `POST /api/brokers/refresh` | Refresh holdings now |
| `POST /api/jobs/daily-snapshot` | Called by the scheduler with a secret |
| `POST /api/auth/...` | Passkey login, device pairing, logout, revoke |

Errors use one shape: `{ code, message, field? }`.

`/api/planner/parse` and the per-resource CRUD routes in the plan are replaced by the on-device parser and `/api/sync`. One parser in one language cannot drift.

### Statement import

`uploaded -> parsing -> needs_password | failed | preview -> committed`

1. Check type and size (10 MB cap), decrypt in memory with the configured password, detect the bank.
2. Parse with pdfplumber into date, narration, debit/credit and balance.
3. **Check the maths**: opening balance + credits - debits must equal closing balance. If not, show a warning and the failing rows; never save silently.
4. Read the account number from the statement and match it to your account. You never pick the account by hand, so one statement cannot land in two accounts.
5. Run the duplicate check, then transfer matching (both below).
6. Preview "42 new, 8 already imported, 3 transfers", then commit in one transaction.
7. The PDF is never written to disk or the bucket.

### Duplicate protection

Guarantee: **each bank transaction is stored once, however many times or in whatever format its statement is uploaded.**

| Case | Handling |
|---|---|
| Same file again | SHA-256 of the file matches a committed import: "Already imported on 28 Dec", nothing is added |
| Same month downloaded again, or PDF then CSV | File differs, so rows are compared: 0 new |
| Overlapping periods (1-31 Dec, then 15 Dec-15 Jan) | Only rows not already stored are added |
| Two genuine ₹20 payments to one shop on one day | Both kept: the statement lists two, so two are stored |
| Double tap, retry, or phone and web at once | Commit locks the account, re-runs the check, and is safe to repeat |
| A row you deleted | Still remembered, so it does not come back |
| Manual entry, then its statement arrives | Offered as "Same as your entry?"; merging keeps your note and category |

**Row check.** Group rows by `account + transaction date + debit/credit + amount`. If a group has *n* stored rows (including deleted ones) and *m* in the statement:

1. Pair them one to one: first by bank reference (UPI RRN / UTR), then by running balance, then by narration. Paired rows are duplicates.
2. If every stored row is paired, the remaining statement rows are new.
3. If unpaired rows remain on *both* sides, show them as "Possible duplicate", unticked, for you to decide.

Narration is only a last resort because PDF and CSV exports can word or cut it differently. On the real Axis statement the plan's original hash would have dropped 10 of 41 genuine rows: six identical fees and six identical refunds.

**Database guard.** `tx_hash = SHA-256(account + date + debit/credit + amount + occurrence_no)` is unique, where `occurrence_no` is the row's position in its group (1, 2, ...). This is the backstop if two imports race; the row check above is what decides whether a row is new.

A re-import never changes existing rows, so your "Why?" notes and categories are safe. Bank-supplied fields are read-only.

### Transfers between your own accounts

SBI → Axis ₹10,000 appears as a debit in one statement and a credit in the other. It is neither spending nor income.

Every transaction has a `flow`:

| Flow | Counts as spending? | Example |
|---|---|---|
| `expense` | Yes | Swiggy, rent, **UPI to another person** |
| `expense` | Yes | **ATM withdrawal, Zerodha, Binance, bank charges** |
| `income` | No | Salary, interest |
| `refund` | No, shown separately | `Rev.of ...` credits. Not subtracted from spending |
| `cash_detail` | No | Cash spent from an ATM withdrawal that already counted |

Owner's rule: **everything that goes out is spending.** The one exception is a move between your own accounts, and only once it is proven by a matching reference or confirmed by you. It is stored as a link between the two rows, not as a flow.

**Matching** needs opposite directions, equal amounts, two different accounts of yours, and dates within 3 days.

| Evidence | Result |
|---|---|
| Same UTR / RRN on both sides | Linked automatically |
| Only amount and date match, or several candidates fit | **Suggested**; you confirm |
| UPI payee name matches the account holder, but the other statement is not uploaded yet | **Suggested**; completed automatically when the other statement arrives with the same reference |

- Amount and date alone never link automatically: ₹5,000 to a friend and an unrelated ₹5,000 credit would hide real spending.
- A suggested pair stays in your spending total until you confirm it, and the header shows how many are waiting.
- Matching runs after every import, so upload order does not matter.
- Your answer is final. A rejected pair is not suggested again.
- A transaction belongs to at most one link. Deleting one side unlinks the other and returns it to review.
- Bank charges are their own row and stay an expense.
- Refunds are not paired with their original charge. In the real Axis statement, six fees were charged including 18% GST and refunded without it, with no reference number, so amounts do not match.
- An ATM withdrawal counts when it happens. Cash entries default to "Paid with ATM cash", so the same money is not counted twice.
- Credit card bill payments count as an expense in v1, because card statements are not imported.

### Portfolio

| Source | Behaviour |
|---|---|
| Kite | The access token dies every morning and Zerodha requires a manual login each day. The app shows "Log in to Kite" when stale and keeps the last holdings meanwhile |
| Mutual funds | Units from Kite if your account returns them, otherwise manual; daily NAV from AMFI |
| Binance | Read-only key, spot balances, converted to INR. Average cost is entered manually in v1 |

- The daily job upserts one row per date in Asia/Kolkata, so re-running is harmless.
- "24h" is accurate for crypto. Stocks and funds are compared with the previous close or NAV, so the label is "vs prev close".

### Audio

Record (AAC on Android, Opus in Chrome) → saved on the device first → upload when online → transcribe → transcript arrives through sync → "Sort it". Cap 10 minutes. A failed transcription keeps the recording and offers Retry.

## 6. Database changes from plan §5

Every synced table gets: `id UUID PRIMARY KEY`, `rev BIGINT`, `created_at`/`updated_at TIMESTAMPTZ`, `deleted_at TIMESTAMPTZ`.

Tables the plan names or needs but does not define:

```sql
accounts        (name, bank, kind /* bank|cash */, last4, own_identifiers /* UPI IDs, name as printed */,
                 last_balance, balance_as_of)
budgets         (month DATE, category_id NULL, amount NUMERIC(12,2))   -- NULL = whole month
categories      (name, sort_order, pattern)
merchant_rules  (match_text, merchant, category_id, location_label)
routines        (title, time_of_day, cadence /* daily|weekly|monthly */, days_mask, archived_at)
routine_logs    (routine_id, log_date, UNIQUE (routine_id, log_date))
goals           (title, horizon /* week|year */, period_start, unit, target, current)
net_worth_daily (snapshot_date UNIQUE, mf_inr, stocks_inr, crypto_inr, total_inr, is_partial)
statement_imports (account_id, file_sha256, status, period_from, period_to, counts, error)
                 -- UNIQUE (account_id, file_sha256) WHERE status = 'committed'
transaction_links (kind /* transfer|reversal */, out_tx_id, in_tx_id NULL,
                 status /* auto|suggested|confirmed|rejected */, matched_by)
                 -- each tx in at most one auto/confirmed link; in_tx_id NULL = waiting for other side
sessions        (token_hash, device_name, last_seen_at, revoked_at)
applied_mutations (mutation_id PRIMARY KEY, applied_at)
```

Corrections to existing tables:

| Plan | Change | Why |
|---|---|---|
| `tx_hash = bank + date + amount + narration` | `account + date + debit/credit + amount + occurrence_no` | The old hash merges two genuine identical payments, and misses duplicates when PDF and CSV narrations differ |
| `transactions` | Add `flow`, `bank_ref`, `balance_after`, `occurrence_no`, `import_id`, `source` (statement or manual) | Needed for duplicate checks and transfers |
| Row delete | Soft delete, hash kept | Re-importing a statement would bring deleted rows back |
| `planner_items.is_expanded` | Device-only | Opening a dropdown should not cause a database write |
| `TIMESTAMP` | `TIMESTAMPTZ` | Needed for correct ordering. Planner date and time stay local, as planned |
| `location_confidence` | Add the column | Described in §3, missing from the SQL |
| `holdings_snapshots` | Unique on date + broker + symbol | Makes the daily job repeatable |

Money is `NUMERIC` in Postgres, a string in JSON and integer paise on the device. Never floating point.

## 7. Security

- **Web**: passkey login, `HttpOnly; Secure; SameSite=Lax` cookie, Origin check on writes. Vercel rewrites `/api/*` to Render so the cookie is first-party. The Android app calls Render directly with its device token. First passkey registration needs a one-time setup code from the server environment.
- **Android**: pair once with a short-lived single-use code shown in the logged-in web app. The device token is stored with Android Keystore encryption, revocable from web. Optional fingerprint lock.
- Every endpoint requires a session except login, pairing and health. Login and pairing are rate limited.
- Broker keys, PDF passwords and the speech key live only in server environment variables. Binance key: read permission only, no trading or withdrawal.
- Bucket is private. Logs exclude narrations, amounts, notes and tokens.
- Android cloud backup is off for app data. Logout clears the device after warning about unsynced changes.

## 8. Hosting

Decided: Vercel, Render and Neon.

| Piece | Choice |
|---|---|
| Web files | **Vercel**, static files, never sleeps |
| API | **Render**, outside the US; Singapore preferred if offered on your plan |
| Database | **Neon Postgres**, in the region closest to the Render API. Use the pooled connection string for the app and the direct one for migrations |
| Audio | S3-compatible private bucket, **still to choose**. Render's free disk is wiped on restart |
| Daily snapshot | External scheduler calling the job endpoint, with retries long enough to cover a cold start |
| Android | Signed APK installed directly; Play Store only if you want it |

PDF and audio uploads pass through the Vercel rewrite on web. Test a 10 MB file early; if it is limited, web uploads go straight to Render with a short-lived upload token.

The API must run outside the US because Binance rejects restricted locations, and it reportedly blocks some datacentre IP ranges too. Test this on the chosen host before building the connector.

## 9. Testing

- **Unit**: quick-add examples plus week, month and year boundaries; streaks; overlap layout; paise arithmetic.
- **Parsers**: redacted SBI and Axis samples with expected rows and balance check; import twice gives zero new rows.
- **Duplicates**: same file; same month as PDF then CSV; overlapping periods in both orders; two identical payments in one day; two commits at once; re-import after a delete.
- **Transfers**: SBI first and Axis first; missing other side; two equal transfers on one day; equal amounts to a friend; month-end transfer landing next month; failed UPI reversal; rejected suggestion stays rejected.
- **Sync**: resend a batch, lose the response, edit offline on two devices, delete against edit, reject a mutation.
- **End to end**: Playwright at 360px, 412px and 1280px, including offline mode.
- **On device**: cold start, scrolling, back button, PDF share, recording, airplane mode.

## 10. Build order

1. **Foundation**: repo, tokens, shell, database, sync, auth.
2. **Planner list + calendar + quick add**, then the first APK on your phone. Speed check decides whether Capacitor stays.
3. **Routine**: heatmap, streaks, goals.
4. **Expenses**: manual entry, ring, ledger; then SBI import with duplicate checks, then Axis import with transfer matching.
5. **Finances**: mock data first, then Binance, funds, Kite.
6. **Notes and audio.**
7. **Hardening**: backup restore test, performance pass, signed release.

Not in v1: ±20-minute location matching (§3 of the plan). The schema stores only a date for each transaction, so there is no time to match against. Merchant rules and manual chips cover it. iOS and push reminders are also out unless you ask.

## 11. Decisions needed

The default applies if you have no preference.

| # | Question | Default |
|---|---|---|
| 1 | Capacitor, or a separate native Android UI? | Capacitor (built this way; confirm after trying it on your phone) |
| 2 | Does an ATM withdrawal count as spending? The mockup counts it, but logging the cash spend too would count it twice | **Decided: yes** |
| 3 | Does net worth include bank balances? The mockup total is only funds + stocks + crypto | Investments only, labelled as such |
| 4 | On phone, does quick add save at once or confirm first? §6 and §7 differ | Phone previews then saves; desktop saves on Enter with Undo |
| 5 | Is a daily manual Kite login acceptable? | Yes |
| 6 | Render: free, or a paid always-on instance? | Free. Only sync, imports and transcription wait for wake-up |
| 7 | Which languages will you speak in audio notes? | English |
| 8 | Is sending recordings to an outside speech service acceptable? | Needs your explicit yes |
| 9 | Does money moved to Zerodha or Binance count as spending? | **Decided: yes** |

## 12. What is needed from you

**Before step 2**
- Android phone model and Android version.
- Android Studio, its SDK and a JDK on this Mac. None is installed now; Node 22 is.

**Before step 4**
- One SBI and one Axis statement, redacted but with the layout intact. Replace names and account numbers with consistent fakes, and keep the narration format and reference-number length. Ideally both cover a month with an SBI ↔ Axis transfer.
- Last 4 digits of each account and your own UPI IDs, entered in the app's settings, not in chat.
- Monthly budget and your category list.

**Before step 5**
- Kite Connect app (the free Personal plan includes holdings, not market data).
- Binance API key with read permission only.
- List of mutual funds and whether they are held in Zerodha Coin.

**Before deployment**
- Vercel, Render and Neon accounts, plus a storage bucket and a speech service. A domain is preferred, because passkeys are tied to it.

Put keys and PDF passwords directly into the local `.env` or the host's settings. Do not paste them into chat.
