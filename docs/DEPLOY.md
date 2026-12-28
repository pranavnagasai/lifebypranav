# Deploying LIFE: Render (API), Vercel (web), APK (Android)

Written 28 December 2026. **None of this has been run yet**: the app has only run locally, and no APK has been built. Menu names on Render, Vercel and Android Studio change now and then.

```
Browser ──> Vercel (static files) ──/api/* rewrite──> Render (FastAPI) ──> Neon (Postgres)
Android app (files inside the APK) ──────https──────> Render
```

Order matters: GitHub → Render → put Render's address in `vercel.json` → Vercel → tell Render the web address → APK.

## Before you start

- Accounts on GitHub, Render, Vercel. Your Neon database already exists.
- A **new, long invite code** for the live app (`APP_PASSCODE`, at least 12 characters, from a password manager). Anyone on the internet can reach the sign-up screen; only someone with this code can create an account.
- Create your own account first. The first account owns the existing data, and is the only one that can use broker keys kept in the server's environment.
- Open the local app and check the top right says **Synced**. The live site has its own empty browser storage and fills itself from Neon.

## 1. Put the code in a private GitHub repository

The commands in this guide start in the project folder.

```bash
git init -b main && git add . && git status
```

Read the list before going on. There must be **no** `.env`, `.xls`, `.xlsx` or `.pdf` (`.gitignore` excludes them). Then:

```bash
git commit -m "LIFE app"
```

Create an empty **private** repository on github.com, then:

```bash
git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git && git push -u origin main
```

## 2. API on Render

1. **New → Blueprint**, pick the repository. Render reads [render.yaml](../render.yaml).
2. Type the values it asks for (copy them from `apps/api/.env`, except the invite code):

| Name | Value |
|---|---|
| `DATABASE_URL` | Neon string with `-pooler` in the host |
| `DATABASE_URL_DIRECT` | Neon string without `-pooler` |
| `APP_PASSCODE` | the new long invite code |
| `KEYS_SECRET` | the same value as in `apps/api/.env`. It locks everyone's saved broker keys |
| `ALLOWED_ORIGINS` | `https://localhost` for now (step 5 adds the web address) |
| `APP_URL` | leave blank for now |
| `BINANCE_API_KEY`, `BINANCE_API_SECRET` | optional, first account only; read-only key. Or leave blank and save it in the app |
| `KITE_API_KEY`, `KITE_API_SECRET` | optional, first account only. Or leave blank and save it in the app |

3. Wait for the deploy, then open `https://YOUR-SERVICE.onrender.com/api/health`. It must show `{"ok":true}`.

Without the Blueprint: **New → Web Service**, root directory `apps/api`, region Singapore, build `pip install -r requirements.lock.txt`, start `alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port $PORT`, and add the same variables plus `PYTHON_VERSION=3.14.3` and `APP_ENV=production`.

No health-check path is set on purpose: each check queries the database, which would keep Neon awake and use up its free hours.

## 3. Point the web app at your API

In [apps/web/vercel.json](../apps/web/vercel.json), add a `rewrites` entry next to `headers`, with **your own** Render address:

```json
"rewrites": [{ "source": "/api/:path*", "destination": "https://YOUR-SERVICE.onrender.com/api/:path*" }],
```

Copy the address from your Render dashboard. Passwords are sent there, so a guessed or mistyped name could send them to someone else's server.

```bash
git commit -am "Point web at the API" && git push
```

## 4. Web on Vercel

1. **Add New → Project**, import the repository.
2. **Root Directory: `apps/web`**. Framework: Next.js. Leave the build settings and environment variables empty.
3. Deploy, and note the address (`https://YOUR-APP.vercel.app`).

## 5. Tell Render the web address

In Render → your service → **Environment**:

| Name | Value |
|---|---|
| `ALLOWED_ORIGINS` | `https://YOUR-APP.vercel.app,https://localhost` |
| `APP_URL` | `https://YOUR-APP.vercel.app` |

No trailing slash, and use the address you will really open. Preview addresses (one per branch) are refused unless listed. Save; Render restarts.

## 6. Check it

- Sign in at the Vercel address with the account you made locally (same database), or create one. The first request may take about a minute.
- Add something, wait for **Synced**, reload.
- **Finances → Update**. Then upload one statement.

Afterwards, in Neon, consider creating a second branch for local development and putting its strings in your local `.env`, so experiments do not touch live data.

## Zerodha and Binance on the live app

- Each person connects their own accounts in the app: **Finances → Connect**.
- Kite: each person creates their own app in developers.kite.trade and sets its redirect URL to the address the Connect screen shows (`https://YOUR-SERVICE.onrender.com/api/brokers/kite/callback`). A Kite app has one redirect URL, so the same app cannot also log in on your local copy until you change it back.
- Binance refuses requests from some locations. If Finances shows a “restricted location” message, make a new Render service in another region (for example Frankfurt). This is untested.

## What the free plan does

- Render sleeps after 15 idle minutes and takes about a minute to wake. Screens still open, because data is on the device.
- The Kite login is held in memory, so after a sleep or restart press **Log in** again.
- 750 free instance hours per workspace per month.

## Releasing changes

`git push`. Vercel and Render redeploy, and database migrations run when the API starts. The Android app does **not** update itself: build a new APK.

---

## 7. Android APK

### Once

1. Install **Android Studio** (2026.1.4 or newer). It brings its own Java. See [NEW-LAPTOP.md](NEW-LAPTOP.md) for the other tools.
2. Open it, finish the setup wizard, and in **SDK Manager** install **Android 17 (API 37)**.

### Every build

Build the web files into the Android project, with your Render address:

```bash
cd apps/web && NEXT_PUBLIC_API_URL=https://YOUR-SERVICE.onrender.com npm run android:sync
```

The address is baked into the app. If you leave it out, the app cannot reach the server. (The script downloads Node 24 for the Capacitor step by itself.)

### Test APK (quickest)

In Android Studio open `apps/web/android`, wait for Gradle to finish, then **Build → Build APK(s)** (newer versions: **Generate App Bundles or APKs**). The file is:

`apps/web/android/app/build/outputs/apk/debug/app-debug.apk`

Or from Terminal, after Android Studio has opened the project once:

```bash
cd apps/web/android && JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleDebug
```

### Put it on your phone

Send the APK to the phone and open it (allow “install unknown apps”), or with USB debugging on:

```bash
~/Library/Android/sdk/platform-tools/adb install -r apps/web/android/app/build/outputs/apk/debug/app-debug.apk
```

### Signed release APK

For the copy you keep using: **Build → Generate Signed App Bundle or APK → APK → Create new keystore**, then choose `release`.

- Save the keystore **outside** the project and back it up with its passwords. Without it you cannot update the installed app; you would have to uninstall first.
- Raise `versionCode` in [apps/web/android/app/build.gradle](../apps/web/android/app/build.gradle) for each release.
- Release builds shrink the code (`minifyEnabled`). Test sign-in and sync on the release APK, not only the debug one.
- A debug and a release APK are signed differently, so uninstall one before installing the other (sync first).

The app still has the default Capacitor icon. To replace it, use Android Studio's **New → Image Asset** on `app/src/main/res`.

## If something fails

See [DEBUGGING.md](DEBUGGING.md).
