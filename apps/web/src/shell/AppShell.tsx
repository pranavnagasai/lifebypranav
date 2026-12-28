'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { usePathname } from 'next/navigation'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { db } from '../data/db'
import { purge } from '../data/retention'
import { startSync } from '../data/sync'
import { fmtFull } from '../domain/dates'
import Expenses from '../features/Expenses'
import Finances from '../features/Finances'
import Planner from '../features/Planner'
import Routine from '../features/Routine'
import { isNative } from '../platform'
import { cx, Toaster, useNow } from '../ui/kit'
import { SignIn, SyncButton } from './Account'
import { useCurrentAdd } from './addAction'
import { ChartIcon, MoonIcon, PlusIcon, SunIcon, WalletIcon } from './icons'

const SECTIONS = [
  { id: 'day', path: '/planner/', label: 'Day', Icon: SunIcon, subs: [['routine', 'Routine'], ['list', 'List'], ['calendar', 'Calendar'], ['notes', 'Notes']] },
  { id: 'money', path: '/expenses/', label: 'Money', Icon: WalletIcon, subs: [['overview', 'Overview'], ['spending', 'Spending'], ['bills', 'Bills'], ['income', 'Income']] },
  { id: 'finances', path: '/finances/', label: 'Finances', Icon: ChartIcon, subs: [['all', 'All'], ['stock', 'Stocks'], ['mf', 'Mutual funds'], ['crypto', 'Crypto']] },
] as const
type Id = (typeof SECTIONS)[number]['id']
const FIRST: Record<Id, string> = { day: 'list', money: 'overview', finances: 'all' }
const never = () => () => {}

export default function AppShell() {
  // Everything shown depends on this device's clock and data, so render only in the browser.
  const client = useSyncExternalStore(never, () => true, () => false)
  return client ? <Gate /> : null
}
function Gate() {
  // The app opens only for someone who has entered the passcode on this device. It then works offline.
  const gate = useLiveQuery(async () => {
    if (!(await db.meta.get('account'))) return 'new'
    return (await db.meta.get('locked')) ? 'expired' : 'open'
  })
  if (!gate) return null
  return gate === 'open' ? <Main /> : <SignIn expired={gate === 'expired'} />
}

/** The sub-tab last used in each section, so returning needs no extra tap. */
function remembered(id: Id): string {
  const saved = localStorage.getItem(`sub.${id}`)
  return SECTIONS.find(s => s.id === id)!.subs.some(([k]) => k === saved) ? saved! : FIRST[id]
}

function Main() {
  const path = usePathname().replace(/\/?$/, '/')
  const current: Id = path === '/expenses/' ? 'money' : path === '/finances/' ? 'finances' : 'day'
  const [subs, setSubs] = useState<Record<Id, string>>(() => ({ day: path === '/routine/' ? 'routine' : remembered('day'), money: remembered('money'), finances: remembered('finances') }))
  // Visited screens stay mounted, so switching back is instant and keeps its state.
  const planner = subs.day !== 'routine'
  const key = current === 'day' ? (planner ? 'planner' : 'routine') : current
  const [visited, setVisited] = useState(() => new Set([key]))
  if (!visited.has(key)) setVisited(new Set(visited).add(key))
  const { date } = useNow()

  useEffect(() => { window.scrollTo(0, 0) }, [current, subs])
  useEffect(startSync, [])
  // Also offline, and when the day changes while the app is open.
  useEffect(() => { void purge(date) }, [date])
  useEffect(() => {
    if (!isNative()) {
      if (process.env.NODE_ENV === 'production') navigator.serviceWorker?.register('/sw.js').catch(() => {})
      return
    }
    // Android back: close a sheet, then go back a tab, then leave.
    let off = () => {}
    void import('@capacitor/app').then(({ App }) =>
      App.addListener('backButton', ({ canGoBack }) => {
        const open = document.querySelector('dialog[open]')
        if (open) open.dispatchEvent(new Event('cancel', { cancelable: true }))
        else if (canGoBack) history.back()
        else void App.exitApp()
      }).then(h => { off = () => void h.remove() }))
    return () => off()
  }, [])

  const section = SECTIONS.find(s => s.id === current)!
  const sub = subs[current]
  const go = (s: (typeof SECTIONS)[number]) => {
    if (s.id !== current) history.pushState(null, '', s.path)
    else window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const setSub = (id: Id, value: string) => {
    localStorage.setItem(`sub.${id}`, value)
    setSubs(o => ({ ...o, [id]: value }))
  }

  return (
    <>
      <header className="sticky top-0 z-10 border-b border-line bg-page pt-[env(safe-area-inset-top)]">
        <div className="mx-auto grid h-16 max-w-6xl grid-cols-[1fr_auto] items-center gap-3 px-4 md:grid-cols-[1fr_auto_1fr] md:px-6">
          <span className="text-base font-bold tracking-tight">LIFE</span>
          <nav aria-label="Sections" className="hidden rounded-full border border-line p-1 md:flex">
            {SECTIONS.map(s => (
              <a key={s.id} href={s.path} aria-current={s.id === current ? 'page' : undefined} onClick={e => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); go(s) } }}
                className={cx('flex min-h-10 items-center gap-2 rounded-full px-5 text-sm', s.id === current ? 'bg-ink font-semibold text-inv' : 'text-dim hover:text-ink')}><s.Icon />{s.label}</a>
            ))}
          </nav>
          <div className="flex items-center justify-end gap-1">
            <AddButton className="hidden size-10 md:grid" />
            <ThemeButton />
            <SyncButton />
          </div>
        </div>
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 md:px-6">
          <div role="tablist" aria-label={section.label} className="-mx-1 flex overflow-x-auto [scrollbar-width:none]">
            {section.subs.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={k === sub} onClick={() => setSub(current, k)} className="min-h-11 shrink-0 px-3 text-sm first:pl-1">
                <span className={cx('block border-b-2 py-1', k === sub ? 'border-accent font-semibold' : 'border-transparent text-dim')}>{label}</span>
              </button>
            ))}
          </div>
          <span className="shrink-0 text-xs text-dim max-md:hidden">{fmtFull(date)}</span>
        </div>
      </header>

      <main className="min-h-dvh pt-2 pb-[calc(6rem+env(safe-area-inset-bottom))] md:min-h-0 md:pb-8">
        {visited.has('routine') && <div hidden={key !== 'routine'}><Routine active={key === 'routine'} /></div>}
        {visited.has('planner') && <div hidden={key !== 'planner'}><Planner active={key === 'planner'} tab={subs.day === 'routine' ? 'list' : subs.day as 'list' | 'calendar' | 'notes'} /></div>}
        {visited.has('money') && <div hidden={key !== 'money'}><Expenses active={key === 'money'} tab={subs.money as 'overview'} setTab={t => setSub('money', t)} /></div>}
        {visited.has('finances') && <div hidden={key !== 'finances'}><Finances active={key === 'finances'} tab={subs.finances as 'all'} /></div>}
      </main>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-10 flex items-center justify-center gap-2 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:hidden">
        <nav aria-label="Sections" className="glass pointer-events-auto flex gap-1 rounded-full border border-line p-1.5">
          {SECTIONS.map(s => (
            <button key={s.id} type="button" aria-label={s.label} aria-current={s.id === current ? 'page' : undefined} onClick={() => go(s)}
              className={cx('flex h-12 min-w-14 items-center justify-center gap-2 rounded-full px-4 text-sm', s.id === current ? 'bg-ink font-semibold text-inv' : 'text-dim')}>
              <s.Icon />{s.id === current && s.label}
            </button>
          ))}
        </nav>
        <AddButton className="pointer-events-auto grid size-14" />
      </div>
      <Toaster />
    </>
  )
}

function AddButton({ className }: { className: string }) {
  const add = useCurrentAdd()
  return (
    <button type="button" aria-label={add?.label ?? 'Add'} title={add?.label} disabled={!add} onClick={() => add?.run()}
      className={cx('shrink-0 place-items-center rounded-full bg-ink text-inv active:opacity-60 disabled:opacity-40', className)}><PlusIcon className="size-5" /></button>
  )
}

function ThemeButton() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== 'light')
  const flip = () => {
    const next = !dark
    document.documentElement.dataset.theme = next ? 'dark' : 'light'
    localStorage.setItem('theme', next ? 'dark' : 'light')
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next ? '#000000' : '#ffffff')
    setDark(next)
  }
  return <button type="button" aria-label={dark ? 'Use light theme' : 'Use dark theme'} onClick={flip} className="grid size-11 place-items-center rounded-full text-dim hover:text-ink">{dark ? <SunIcon /> : <MoonIcon />}</button>
}
