'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ApiError } from '../data/api'
import { db, type Holding, type NetWorth } from '../data/db'
import { appStats, cachedPortfolio, dayChange, kiteLogin, refreshPortfolio, type Feed, type Source } from '../data/portfolio'
import { create, remove, restore, setNetWorth, update } from '../data/repo'
import { addDays, fmtDay, fmtTime, iso } from '../domain/dates'
import { inr, inrWhole } from '../domain/money'
import { percent } from '../domain/slices'
import { useAddAction } from '../shell/addAction'
import { RefreshIcon } from '../shell/icons'
import { LineChart } from '../ui/LineChart'
import KeysSheet from './KeysSheet'
import { Button, Card, cx, Field, inputClass, Page, Segmented, Sheet, showToast, useNow } from '../ui/kit'

type Class = Holding['asset_class']
type Tab = 'all' | Class
const GROUPS = [['stock', 'Stocks'], ['mf', 'Mutual funds'], ['crypto', 'Crypto']] as const
const ONE: Record<Class, string> = { stock: 'Stock', mf: 'Fund', crypto: 'Coin' }
const SOURCE: Record<Source, string> = { kite: 'Zerodha Kite', binance: 'Binance' }
type Row = { key: string; from: Source | 'typed'; asset_class: Class; name: string; value: number; units: number; avg: number | null; price: number; prev: number | null; typed?: Holding }

const paise = (units: number, price: number) => Math.round(units * price * 100)
const total = (n: NetWorth) => n.mf_inr + n.stocks_inr + n.crypto_inr
const pct = (now: number, before: number) => { const p = ((now - before) / before) * 100; return `${p < 0 ? '−' : '+'}${Math.abs(p).toFixed(1)}%` }
const price = (n: number) => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: n < 100 ? 4 : 2 })
/** "▲ ₹12.40 (+1.2%)", from paise and the value before the change. */
const moved = (change: number, before: number) => `${change < 0 ? '▼' : '▲'} ${inr(Math.abs(change))}${before ? ` (${pct(before + change, before)})` : ''}`
/** Typed holdings have no day-old price, only the last one you entered. */
const dayOf = (r: Row) => ({ units: r.units, price: r.price, prev: r.from === 'typed' ? null : r.prev })
/** Binance trades round the clock; Zerodha and mutual funds go by the trading day. */
const dayLabel = (r: Row) => (r.from === 'binance' || r.asset_class === 'crypto' ? '24h' : 'Today')
const at = (when: string) => { const d = new Date(when), time = fmtTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`); return iso(d) === iso(new Date()) ? time : `${fmtDay(iso(d))}, ${time}` }

export default function Finances({ active, tab }: { active: boolean; tab: Tab }) {
  const { date } = useNow()
  const [detail, setDetail] = useState<string | null>(null)
  const [edit, setEdit] = useState<Holding | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const data = useLiveQuery(async () => ({
    holdings: (await db.holdings.toArray()).filter(h => !h.deleted_at),
    history: (await db.net_worth_daily.where('snapshot_date').between(addDays(date, -29), date, true, true).sortBy('snapshot_date')),
    live: await cachedPortfolio(),
  }), [date])

  const refresh = useCallback(async () => {
    setBusy(true)
    setProblem('')
    try {
      await refreshPortfolio()
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Could not update.')
    } finally {
      setBusy(false)
    }
  }, [])
  // Opening this screen updates anything older than five minutes: no button needed.
  useEffect(() => {
    if (!active) return
    const back = new URLSearchParams(location.search).get('kite')
    if (back) {
      history.replaceState(null, '', location.pathname)
      showToast({ text: back === 'connected' ? 'Kite connected' : 'Kite login did not finish. Try again.' })
    }
    void cachedPortfolio().then(p => { if (back || !p || Date.now() - Date.parse(p.fetched_at) > 5 * 60_000) void refresh() })
    const wake = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', wake)
    return () => document.removeEventListener('visibilitychange', wake)
  }, [active, refresh])

  useAddAction(active, 'Add holding', () => setEdit('new'))

  const feeds = (['kite', 'binance'] as const).map(s => [s, data?.live?.[s]] as const)
  const rows: Row[] = [
    ...feeds.flatMap(([s, f]) => (f?.holdings ?? []).map(h => ({ key: `${s}:${h.asset_class}:${h.symbol}`, from: s, asset_class: h.asset_class, name: h.name, value: paise(h.units, h.current_price), units: h.units, avg: h.avg_price ?? null, price: h.current_price, prev: h.prev_price ?? null }))),
    ...(data?.holdings ?? []).map(h => ({ key: h.id, from: 'typed' as const, asset_class: h.asset_class, name: h.name, value: paise(h.units, h.current_price), units: h.units, avg: h.avg_price ?? null, price: h.current_price, prev: h.prev_price ?? null, typed: h })),
  ].sort((a, b) => b.value - a.value)
  const sum = (c?: Class) => rows.filter(r => !c || r.asset_class === c).reduce((n, r) => n + r.value, 0)
  const mf = sum('mf'), st = sum('stock'), cr = sum('crypto')

  // One snapshot a day. It waits until every connected account has been read today, so a half total is never recorded.
  const complete = data?.live && feeds.every(([, f]) => !f || f.status === 'not_configured' || f.status === 'unsafe_key' || (f.as_of && iso(new Date(f.as_of)) === date))
  const saved = data?.history.find(h => h.snapshot_date === date)
  const stale = complete && (rows.length > 0 || saved) && (!saved || saved.mf_inr !== mf || saved.stocks_inr !== st || saved.crypto_inr !== cr)
  useEffect(() => {
    if (stale) void setNetWorth(date, { mf_inr: mf, stocks_inr: st, crypto_inr: cr })
  }, [stale, date, mf, st, cr])
  if (!data) return null

  const now = mf + st + cr
  const shown = tab === 'all' ? rows : rows.filter(r => r.asset_class === tab)
  // Binance also holds stock tokens, so it belongs on the Stocks tab when it has some.
  const sources = tab === 'all' ? feeds : feeds.filter(([s, f]) => (s === 'binance') === (tab === 'crypto') || f?.holdings?.some(h => h.asset_class === tab))
  const names = new Set(rows.filter(r => r.from !== 'typed').map(r => r.name.toLowerCase()))
  const day = dayChange(shown.map(dayOf))
  const whole = shown.reduce((n, r) => n + r.value, 0)
  const typed = shown.filter(r => r.from === 'typed')
  const share = tab === 'all' ? 'of net worth' : `of ${GROUPS.find(g => g[0] === tab)![1].toLowerCase()}`

  return (
    <Page>
      <Card className="p-4">
        <div className="flex items-start justify-between gap-2">
          <p className="text-xs text-dim">{tab === 'all' ? 'Net worth (investments)' : GROUPS.find(g => g[0] === tab)![1]}</p>
          <Button kind="ghost" className="-mr-3 -mt-3 flex items-center gap-1.5" disabled={busy} onClick={() => void refresh()}><RefreshIcon />{busy ? 'Updating…' : 'Update'}</Button>
        </div>
        <p className="num text-4xl font-bold">{inrWhole(tab === 'all' ? now : sum(tab))}</p>
        {day.known > 0 && (
          <p className="num text-sm font-semibold">{moved(day.change, day.before)} <span className="font-normal text-dim">last 24h{day.missing > 0 && ` · ${day.missing} without a figure`}</span></p>
        )}
        {tab === 'all' && (
          <ul className="mt-3 flex flex-wrap gap-2 text-xs">
            {GROUPS.map(([k, label]) => <li key={k} className="rounded-full bg-soft px-3 py-1.5">{label} <b className="num">{inrWhole(sum(k))}</b></li>)}
          </ul>
        )}
        {problem && <p role="alert" className="mt-2 text-sm">! {problem}{data.live && ` Showing figures from ${at(data.live.fetched_at)}.`}</p>}
      </Card>

      <div className="mt-3 grid items-start gap-3 md:grid-cols-2">
        {sources.map(([s, f]) => <AppCard key={s} source={s} feed={f} rows={shown.filter(r => r.from === s)} whole={whole} share={share} byType={tab === 'all'} />)}
        {typed.length > 0 && <AppCard rows={typed} whole={whole} share={share} byType={tab === 'all'} />}
      </div>

      {tab === 'all' && (
        <Card className="mt-3 px-4">
          <LineChart points={data.history.map(h => ({ date: h.snapshot_date, value: total(h) }))} from={addDays(date, -29)} to={date} format={inrWhole} caption="Net worth, last 30 days" empty="The 30-day line appears after two days of values." />
        </Card>
      )}

      <Card className="mt-3 overflow-hidden">
        {!shown.length && <p className="p-4 text-sm text-dim">Nothing here yet. Connect an account, or add a holding with +.</p>}
        {GROUPS.filter(([k]) => tab === 'all' || k === tab).map(([k, label]) => {
          const list = shown.filter(r => r.asset_class === k)
          return list.length > 0 && (
            <section key={k}>
              {tab === 'all' && <h3 className="flex justify-between border-y border-line bg-soft px-4 py-1.5 text-xs text-dim"><span>{label}</span><span className="num">{inrWhole(sum(k))}</span></h3>}
              <ul className="divide-y divide-line">
                {list.map(r => (
                  <li key={r.key}>
                    <button type="button" aria-expanded={detail === r.key} onClick={() => setDetail(detail === r.key ? null : r.key)} className="flex min-h-14 w-full items-center gap-3 px-4 py-1 text-left">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{r.name}</span>
                        <span className="num block text-xs">{price(r.price)} <span className="text-dim">each</span></span>
                        <span className="num block truncate text-xs text-dim">Qty {r.units.toLocaleString('en-IN', { maximumFractionDigits: 8 })} · {r.from === 'typed' ? 'typed by you' : SOURCE[r.from]}</span>
                      </span>
                      <span className="num shrink-0 text-right text-sm">
                        {inr(r.value)}
                        <span className="block text-xs">{r.from !== 'typed' && r.prev ? `${dayLabel(r)} ${moved(dayChange([dayOf(r)]).change, dayChange([dayOf(r)]).before)}` : <span className="text-dim">{dayLabel(r)} —</span>}</span>
                        {r.avg ? <span className="block text-xs text-dim">Overall {pct(r.price, r.avg)}</span> : null}
                      </span>
                    </button>
                    {r.typed && names.has(r.name.toLowerCase()) && <p role="alert" className="px-4 pb-2 text-xs">! Also read from a connected account, so it is counted twice. Delete this typed one.</p>}
                    {detail === r.key && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3 text-xs text-dim">
                        <span className="num">{r.avg ? `Average ${price(r.avg)} · ${r.price >= r.avg ? 'gain' : 'loss'} ${inrWhole(Math.abs(r.value - paise(r.units, r.avg)))}` : 'No buy price known'}{r.prev ? ` · ${r.from === 'typed' ? 'last entered' : r.asset_class === 'crypto' ? '24h ago' : 'previous close'} ${price(r.prev)}` : ''}</span>
                        {r.typed && <Button onClick={() => setEdit(r.typed!)}>Edit</Button>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </Card>
      <Button className="mt-3 w-full border-dashed" onClick={() => setEdit('new')}>+ Add holding by hand</Button>
      {edit && <HoldingSheet item={edit === 'new' ? null : edit} start={tab === 'all' ? 'stock' : tab} counts={data.holdings} date={date} onClose={() => setEdit(null)} />}
    </Page>
  )
}

const Stat = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3 py-1.5"><dt className="shrink-0 text-dim">{label}</dt><dd className="num min-w-0 text-right font-semibold">{children}</dd></div>
)

/** Everything known about one app, or about what you typed. A figure the app does not give is said to be missing, never shown as zero. */
function AppCard({ source, feed, rows, whole, share, byType }: { source?: Source; feed?: Feed; rows: Row[]; whole: number; share: string; byType: boolean }) {
  const [error, setError] = useState('')
  const [connect, setConnect] = useState(false)
  const missing = feed?.status === 'not_configured' || feed?.status === 'unsafe_key'
  const login = () => void kiteLogin().catch(e => setError(e instanceof Error ? e.message : 'Could not start the login.'))
  const s = appStats(rows.map(r => ({ ...r, ...dayOf(r) })))
  const read = !source || Boolean(feed?.holdings)
  const status = !source ? 'Entered by hand' : !feed ? 'Checking…'
    : feed.status === 'ok' ? `Updated ${at(feed.as_of!)}`
    : feed.status === 'not_configured' ? (feed.message ?? 'Not connected.')
    : feed.status === 'login_required' ? `Zerodha asks you to log in once a day.${feed.as_of ? ` Showing ${at(feed.as_of)}.` : ''}`
    : `${feed.message}${feed.as_of ? ` Showing ${at(feed.as_of)}.` : ''}`
  const types = byType ? GROUPS.map(([k, label]) => ({ name: label, value: rows.filter(r => r.asset_class === k).reduce((n, r) => n + r.value, 0) })).filter(t => t.value !== 0) : []
  const wallets = byType ? (feed?.wallets ?? []).map(w => ({ name: w.name, value: Math.round(w.value * 100) })) : []
  const parts = (title: string, list: { name: string; value: number }[]) => list.length > 0 && (
    <div className="border-t border-line py-2">
      <h3 className="text-xs uppercase tracking-wide text-dim">{title}</h3>
      <dl>{list.map(x => <Stat key={x.name} label={x.name}>{inr(x.value)}</Stat>)}</dl>
    </div>
  )
  return (
    <Card className="p-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">{source ? SOURCE[source] : 'Typed by you'}</h2>
          <p className={cx('text-xs', feed?.status === 'error' || feed?.status === 'unsafe_key' ? 'text-ink' : 'text-dim')}>{status}</p>
        </div>
        {feed?.status === 'login_required' && <Button kind="primary" className="shrink-0" onClick={login}>Log in</Button>}
        {source && missing && <Button kind="primary" className="shrink-0" onClick={() => setConnect(true)}>Connect</Button>}
        {source && feed && !missing && <Button kind="ghost" className="-mr-3 shrink-0" aria-label={`${SOURCE[source]} keys`} onClick={() => setConnect(true)}>Keys</Button>}
      </div>
      {connect && source && <KeysSheet source={source} onClose={() => setConnect(false)} />}
      {error && <p role="alert" className="pt-1 text-xs">! {error}</p>}
      {!read && feed?.status === 'login_required' && <p className="pt-2 text-xs text-dim">Log in to see its value, today’s and overall profit or loss, and your holdings.</p>}
      {read && (
        <>
          <p className="num pt-2 text-2xl font-bold">{inr(s.value)}</p>
          <p className="text-xs text-dim">{percent(s.value, whole)} {share} · {s.count} {s.count === 1 ? 'holding' : 'holdings'}</p>
          <dl className="mt-2 border-t border-line py-1">
            {source && <Stat label={source === 'kite' ? 'Today' : 'Last 24h'}>{s.day.known ? moved(s.day.change, s.day.before) : '—'}{s.day.known > 0 && s.day.missing > 0 && <span className="block text-xs font-normal text-dim">{s.day.missing} without a figure</span>}</Stat>}
            <Stat label="Invested">{s.overall ? inr(s.overall.invested) : <span className="font-normal text-dim">{source === 'binance' ? 'Not given by Binance' : '—'}</span>}{s.overall && s.overall.priced < s.count && <span className="block text-xs font-normal text-dim">for {s.overall.priced} of {s.count}</span>}</Stat>
            <Stat label="Overall profit/loss">{s.overall ? moved(s.overall.change, s.overall.invested) : '—'}</Stat>
            {s.best && <Stat label="Best">{s.best.name} {s.best.percent < 0 ? '▼' : '▲'} {Math.abs(s.best.percent).toFixed(1)}%</Stat>}
            {s.worst && <Stat label="Worst">{s.worst.name} {s.worst.percent < 0 ? '▼' : '▲'} {Math.abs(s.worst.percent).toFixed(1)}%</Stat>}
          </dl>
          {parts('By type', types)}
          {parts('By wallet', wallets)}
        </>
      )}
      {feed?.status === 'ok' && feed.note && <p className="border-t border-line pt-2 text-xs text-dim">{feed.note}</p>}
      {feed?.warnings?.map(w => <p key={w} className="pt-1 text-xs">! {w}</p>)}
    </Card>
  )
}

function HoldingSheet({ item, start, counts, date, onClose }: { item: Holding | null; start: Class; counts: Holding[]; date: string; onClose: () => void }) {
  const [cls, setCls] = useState<Class>(item?.asset_class ?? start)
  const [f, set] = useState({ name: item?.name ?? '', units: String(item?.units ?? ''), avg: String(item?.avg_price ?? ''), now: String(item?.current_price ?? '') })
  const [error, setError] = useState('')
  const fallback = `${ONE[cls]} ${counts.filter(h => h.asset_class === cls).length + 1}`
  const units = f.units ? Number(f.units) : 1, current = Number(f.now || f.avg)
  const num = (k: 'units' | 'avg' | 'now', label: string, placeholder: string) => (
    <Field label={label}><input className={inputClass} type="number" step="any" min="0" placeholder={placeholder} value={f[k]} onChange={e => { set({ ...f, [k]: e.target.value }); setError('') }} /></Field>
  )
  return (
    <Sheet title={item ? 'Edit holding' : 'New holding'} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        if (!current) return setError('Enter a price: either what you paid or the price now.')
        // The first price change of a day keeps the earlier price for the day's delta.
        const prev = item && item.current_price !== current && item.price_as_of !== date ? item.current_price : (item?.prev_price ?? null)
        const v = { asset_class: cls, name: f.name.trim() || fallback, units, avg_price: f.avg ? Number(f.avg) : null, current_price: current, prev_price: prev, price_as_of: date }
        await (item ? update('holdings', item.id, v) : create('holdings', v))
        onClose()
      }}>
        <Segmented value={cls} onChange={setCls} options={[['stock', 'Stock'], ['mf', 'Fund'], ['crypto', 'Crypto']]} />
        <Field label="Name"><input className={inputClass} maxLength={120} value={f.name} onChange={e => set({ ...f, name: e.target.value })} placeholder={`Optional. Empty saves it as “${fallback}”`} /></Field>
        <div className="grid grid-cols-3 gap-2">{num('units', 'Units', '1')}{num('avg', 'Paid each ₹', 'unknown')}{num('now', 'Price now ₹', f.avg || 'required')}</div>
        {error && <p role="alert" className="text-sm">! {error}</p>}
        {current > 0 && <p className="num text-xs text-dim">Saves {units} × {price(current)} = {inrWhole(paise(units, current))}</p>}
        <div className="flex gap-2">
          {item && <Button onClick={async () => { await remove('holdings', item.id); onClose(); showToast({ text: 'Holding deleted', undo: () => void restore('holdings', item.id) }) }}>Delete</Button>}
          <Button type="submit" kind="primary" className="flex-1">Save</Button>
        </div>
      </form>
    </Sheet>
  )
}
