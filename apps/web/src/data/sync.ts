import { useSyncExternalStore } from 'react'
import { isNative, setToken } from '../platform'
import { api, ApiError } from './api'
import { db, TABLES, type Pending, type TableName } from './db'
import { purge } from './retention'
import { fromWire, toWire } from './wire'

type Row = Record<string, unknown> & { id: string }
type Reply = {
  results: { id: string; status: 'ok' | 'rejected'; error?: string; row?: Row | null }[]
  changes: Partial<Record<TableName, Row[]>>; cursor: number; hasMore: boolean
}
export type Status = { phase: 'idle' | 'syncing' | 'offline' | 'signed-out' | 'error'; message?: string }

let status: Status = { phase: 'idle' }
const subs = new Set<() => void>()
const set = (s: Status) => {
  status = s
  subs.forEach(f => f())
}
export const useSyncStatus = () =>
  useSyncExternalStore(f => (subs.add(f), () => void subs.delete(f)), () => status, () => status)

const BATCH = 200
let timer: ReturnType<typeof setTimeout> | undefined
let failures = 0
export function scheduleSync(ms = 1000) {
  clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), ms)
}

export async function syncNow(): Promise<void> {
  clearTimeout(timer)
  const run = async () => {
    if (!(await db.meta.get('account'))) return // nothing is sent before sign-in
    set({ phase: 'syncing' })
    try {
      while (await round());
      await purge()
      failures = 0
      if (status.phase === 'syncing') set({ phase: 'idle' })
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(500, 'error', 'Sync failed.')
      if (err.status === 401) return set({ phase: 'signed-out', message: 'Sign in again to sync.' })
      set({ phase: err.status === 0 ? 'offline' : 'error', message: err.message })
      scheduleSync(Math.min(300_000, 2000 * 2 ** failures++))
    }
  }
  // One tab syncs at a time. If another holds the lock it will send our queued rows; check again shortly.
  if (navigator.locks) await navigator.locks.request('sync', { ifAvailable: true }, l => (l ? run() : void scheduleSync(3000)))
  else await run()
}

/** One request. Returns true while there is more to send or fetch. */
async function round(): Promise<boolean> {
  const batch = await db.outbox.orderBy('seq').limit(BATCH).toArray()
  const cursor = ((await db.meta.get('cursor'))?.value as number) ?? 0
  const user = ((await db.meta.get('user'))?.value as Me | undefined)?.id
  const r = await api<Reply>('/sync', {
    cursor, user,
    mutations: batch.map(m => ({ id: m.mutationId, table: m.table, rowId: m.rowId, op: m.op, fields: toWire(m.table, m.fields) })),
  })
  let more = false
  let rejected: string | undefined
  await db.transaction('rw', [...TABLES.map(t => db.table(t)), db.outbox, db.meta], async () => {
    await db.outbox.bulkDelete(batch.map(m => m.seq))
    const touched = new Set<string>()
    for (const res of r.results) {
      if (res.status === 'ok') continue
      const m = batch.find(b => b.mutationId === res.id)!
      rejected = res.error
      if (res.row) await db.table(m.table).put(fromWire(m.table, res.row))
      else await db.table(m.table).delete(m.rowId)
      touched.add(m.rowId)
    }
    for (const t of TABLES) {
      const rows = r.changes[t]
      if (!rows) continue
      await db.table(t).bulkPut(rows.map(x => fromWire(t, x)))
      rows.forEach(x => touched.add(x.id))
    }
    // Edits made while the request was in flight stay on top of what came back.
    const pending = await db.outbox.orderBy('seq').toArray()
    for (const p of pending) if (touched.has(p.rowId)) await reapply(p)
    await db.meta.put({ key: 'cursor', value: r.cursor })
    more = r.hasMore || pending.length > 0
  })
  if (rejected) set({ phase: 'error', message: `A change was not saved: ${rejected}` })
  return more
}
async function reapply(p: Pending) {
  const t = db.table(p.table)
  if (p.op === 'upsert') await t.put({ ...(await t.get(p.rowId)), ...p.fields, id: p.rowId })
  else if (p.op === 'update') await t.update(p.rowId, p.fields)
  else await t.update(p.rowId, { deleted_at: p.op === 'delete' ? new Date().toISOString() : null })
}

export type Me = { id: string; email: string; owner: boolean }
type Entered = { token?: string; user: Me }
const client = () => (isNative() ? 'android' : 'web')

export const signIn = async (email: string, password: string) =>
  enter(await api<Entered>('/auth/login', { email, password, client: client() }))
export const signUp = async (email: string, password: string, inviteCode: string) =>
  enter(await api<Entered>('/auth/signup', { email, password, invite_code: inviteCode, client: client() }))

async function enter({ token, user }: Entered) {
  if (token) await setToken(token)
  // What is on this device belongs to one person. Anyone else signing in starts clean.
  // Data from before accounts existed belongs to the first account.
  const before = (await db.meta.get('user'))?.value as Me | undefined
  const someoneElses = before ? before.id !== user.id : !user.owner && Boolean(await db.meta.get('account'))
  if (someoneElses) {
    await db.delete()
    await db.open()
  }
  await db.meta.bulkPut([{ key: 'account', value: true }, { key: 'user', value: user }])
  await db.meta.delete('locked')
  failures = 0
  if (someoneElses) return location.replace('/planner/')
  void syncNow()
}
/** Removes everything from this device. The caller warns about unsynced changes first. */
export async function signOut() {
  await api('/auth/logout', {}, 5000).catch(() => {})
  await setToken(null)
  await db.delete()
  location.replace('/')
}
export function startSync() {
  const wake = () => document.visibilityState === 'visible' && void syncNow()
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
  wake()
  return () => {
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('online', wake)
  }
}
