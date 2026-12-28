/** Holdings read from Kite and Binance by the server. Kept on the device so they show at once and offline. */
import type { Holding } from './db'
import { api } from './api'
import { db } from './db'
import { isNative } from '../platform'

export type Source = 'kite' | 'binance'
export type Live = Pick<Holding, 'asset_class' | 'name' | 'units' | 'current_price' | 'avg_price' | 'prev_price'> & { symbol: string }
export type Feed = {
  status: 'ok' | 'not_configured' | 'login_required' | 'error' | 'unsafe_key'
  message?: string; note?: string; warnings?: string[]; holdings?: Live[]
  /** Binance only: its own total for each wallet, in rupees. */
  wallets?: { name: string; value: number }[]
  /** When the holdings were read, which may be older than the last attempt. */
  as_of?: string
}
export type Portfolio = { kite: Feed; binance: Feed; fetched_at: string }

/** A failed or expired fetch keeps the last good figures, with their own time. */
export function mergeFeed(old: Feed | undefined, next: Feed, at: string): Feed {
  if (next.status === 'ok') return { ...next, as_of: at }
  if (next.status === 'not_configured' || next.status === 'unsafe_key') return next
  return { ...next, holdings: old?.holdings, wallets: old?.wallets, as_of: old?.as_of, note: old?.note }
}
/**
 * Profit or loss over the last day, in paise, for holdings read from a connected account.
 * Stocks compare with the previous close, coins with 24 hours ago. Without an earlier price, a holding is left out.
 */
export function dayChange(holdings: { units: number; price: number; prev: number | null }[]) {
  let change = 0, before = 0, missing = 0
  for (const h of holdings) {
    if (!h.prev) { missing++; continue }
    change += Math.round(h.units * (h.price - h.prev) * 100)
    before += Math.round(h.units * h.prev * 100)
  }
  return { change, before, missing, known: holdings.length - missing }
}
/** The figures shown for one app. Money is in paise; anything the app does not tell is left out, not guessed. */
export function appStats(holdings: { name: string; units: number; price: number; prev: number | null; avg: number | null; value: number }[]) {
  let value = 0, invested = 0, now = 0, priced = 0
  for (const h of holdings) {
    value += h.value
    if (h.avg) { priced++; invested += Math.round(h.units * h.avg * 100); now += h.value }
  }
  const moves = holdings.filter(h => h.prev && h.units > 0).map(h => ({ name: h.name, percent: (h.price / h.prev! - 1) * 100 })).sort((a, b) => b.percent - a.percent)
  return {
    value, count: holdings.length, day: dayChange(holdings),
    /** Null when no holding has a buy price. */
    overall: priced ? { invested, change: now - invested, priced } : null,
    best: moves.length > 1 ? moves[0] : undefined, worst: moves.length > 1 ? moves.at(-1) : undefined,
  }
}
export const cachedPortfolio = async () => (await db.meta.get('portfolio'))?.value as Portfolio | undefined

let running: Promise<void> | null = null
export function refreshPortfolio(): Promise<void> {
  return (running ??= (async () => {
    const next = await api<Portfolio>('/brokers/portfolio', {})
    const old = await cachedPortfolio()
    const value: Portfolio = { fetched_at: next.fetched_at, kite: mergeFeed(old?.kite, next.kite, next.fetched_at), binance: mergeFeed(old?.binance, next.binance, next.fetched_at) }
    await db.meta.put({ key: 'portfolio', value })
  })().finally(() => { running = null }))
}
/** Where each app's keys come from: saved in the app, or the server's own .env. Keys are never sent back. */
export type KeyStatus = { can_store: boolean; callback: string } & Record<Source, { source: 'app' | 'server' | null; hint: string | null }>
export const keyStatus = () => api<KeyStatus>('/brokers/keys', {})

/** Holdings read with the old keys are dropped, then read again. */
async function changeKeys(path: string, broker: Source, more: object = {}) {
  const status = await api<KeyStatus>(path, { broker, ...more })
  await running?.catch(() => {})
  const old = await cachedPortfolio()
  if (old) await db.meta.put({ key: 'portfolio', value: { ...old, [broker]: { status: 'not_configured' } } })
  void refreshPortfolio().catch(() => {})
  return status
}
export const saveKeys = (broker: Source, api_key: string, api_secret: string) => changeKeys('/brokers/keys/save', broker, { api_key, api_secret })
export const removeKeys = (broker: Source) => changeKeys('/brokers/keys/remove', broker)

export async function kiteLogin() {
  const { url } = await api<{ url: string }>('/brokers/kite/login', {})
  // Only ever Zerodha's own login page.
  if (!url.startsWith('https://kite.zerodha.com/')) throw new Error('Unexpected login address.')
  if (isNative()) window.open(url, '_blank')
  else window.location.assign(url)
}
