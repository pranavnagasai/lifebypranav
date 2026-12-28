'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../data/api'
import { db } from '../data/db'
import { signIn, signOut, signUp, syncNow, useSyncStatus, type Me } from '../data/sync'
import { Button, Card, cx, Field, inputClass, Segmented, Sheet } from '../ui/kit'

type Mode = 'in' | 'up'

function SignInForm({ mode }: { mode: Mode }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const up = mode === 'up'
  return (
    <form className="space-y-3" onSubmit={async e => {
      e.preventDefault()
      setBusy(true)
      setError('')
      try {
        await (up ? signUp(email, password, code) : signIn(email, password))
      } catch (err) {
        setError(err instanceof ApiError ? err.message : up ? 'Could not create the account.' : 'Sign-in failed.')
      } finally {
        setBusy(false)
      }
    }}>
      <Field label="Email">
        <input className={inputClass} type="email" autoFocus autoComplete="email" required maxLength={200} value={email} onChange={e => setEmail(e.target.value)} />
      </Field>
      <Field label={up ? 'Password (8 characters or more)' : 'Password'}>
        <input className={inputClass} type="password" autoComplete={up ? 'new-password' : 'current-password'} required minLength={up ? 8 : undefined} maxLength={200} value={password} onChange={e => setPassword(e.target.value)} />
      </Field>
      {up && (
        <Field label="Invite code (from whoever runs this server)">
          <input className={inputClass} type="password" autoComplete="off" required maxLength={200} value={code} onChange={e => setCode(e.target.value)} />
        </Field>
      )}
      {error && <p role="alert" className="text-sm">! {error}</p>}
      <Button type="submit" kind="primary" className="w-full" disabled={busy}>{busy ? 'One moment… (the server may be waking up)' : up ? 'Create account' : 'Sign in'}</Button>
    </form>
  )
}

export function SignIn({ expired }: { expired: boolean }) {
  const [chosen, setMode] = useState<Mode | null>(null)
  const [status, setStatus] = useState<{ any: boolean; open: boolean } | null>(null)
  useEffect(() => { void api<{ any: boolean; open: boolean }>('/auth/status', {}).then(setStatus).catch(() => {}) }, [])
  // With no account on the server yet, start on "Create account".
  const mode: Mode = chosen ?? (status && !status.any ? 'up' : 'in')
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-4">
      <Card className="space-y-5 p-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">LIFE</h1>
          <p className="mt-1 text-sm text-dim">{expired ? 'Sign in again to carry on. Nothing on this device is lost.' : 'Your routine, money and plan.'}</p>
        </div>
        {status?.open !== false && <Segmented value={mode} onChange={setMode} options={[['in', 'Sign in'], ['up', 'Create account']]} />}
        <SignInForm key={mode} mode={mode} />
      </Card>
    </main>
  )
}

const LABEL = { idle: 'Synced', syncing: 'Syncing…', offline: 'Offline', 'signed-out': 'Signed out', error: 'Sync problem' }
export function SyncButton() {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const s = useSyncStatus()
  const waiting = useLiveQuery(() => db.outbox.count()) ?? 0
  const me = useLiveQuery(async () => (await db.meta.get('user'))?.value as Me | undefined)
  const label = s.phase === 'idle' && waiting ? `${waiting} waiting` : LABEL[s.phase]
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cx('num min-h-11 rounded-full px-2 text-xs', s.phase === 'error' ? 'text-ink underline' : 'text-dim')}>{label}</button>
      {open && (
        <Sheet title="Account" onClose={() => { setOpen(false); setConfirm(false) }}>
          {me && <p className="break-all text-sm font-semibold">{me.email}</p>}
          <p className="text-sm text-dim">
            {s.message ?? 'Your data is saved on this device and synced to your database.'}
            {waiting > 0 && ` ${waiting} change${waiting === 1 ? '' : 's'} not synced yet.`}
          </p>
          <p className="text-xs text-dim">Finished tasks are erased the next day unless you save them. Expenses are erased after a year.</p>
          <Button kind="primary" className="w-full" onClick={() => void syncNow()}>Sync now</Button>
          {confirm ? (
            <div className="space-y-2">
              <p className="text-sm">This removes all data from this device.{waiting > 0 && ` ${waiting} unsynced change${waiting === 1 ? '' : 's'} will be lost.`}</p>
              <Button className="w-full" onClick={() => void signOut()}>Sign out and clear device</Button>
            </div>
          ) : <Button className="w-full" onClick={() => setConfirm(true)}>Sign out</Button>}
        </Sheet>
      )}
    </>
  )
}
