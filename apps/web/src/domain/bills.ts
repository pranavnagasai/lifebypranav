import type { Bill, BillMark, Tx } from '../data/db'
import { addDays, addMonths, parseIso } from './dates'
import { isEarning, isSpend } from './ledger'

export type Due = { bill: Bill; date: string; mark?: BillMark; tx?: Tx; state: 'paid' | 'overdue' | 'soon' | 'later' }

const days = (s: string) => Math.round(parseIso(s).getTime() / 86_400_000)
const lastDay = (month: string) => Number(addDays(addMonths(month, 1), -1).slice(8))

/** Every date a bill falls due between two dates. A bill on the 31st falls on the last day of shorter months. */
export function dueDates(b: Pick<Bill, 'cadence' | 'due_date'>, from: string, to: string): string[] {
  const out: string[] = []
  const add = (d: string) => { if (d >= from && d <= to) out.push(d) }
  if (b.cadence === 'once') add(b.due_date)
  else if (b.cadence === 'weekly') for (let d = b.due_date; d <= to; d = addDays(d, 7)) add(d)
  else {
    const day = Number(b.due_date.slice(8))
    for (let m = b.due_date.slice(0, 8) + '01'; m <= to; m = addMonths(m, b.cadence === 'yearly' ? 12 : 1))
      add(m.slice(0, 8) + String(Math.min(day, lastDay(m))).padStart(2, '0'))
  }
  return out
}

const COMMON = new Set(['bill', 'bills', 'payment', 'pay', 'the', 'for', 'new', 'monthly', 'fee', 'fees'])
/** How well a transaction fits a due date (lower is better), or null if it does not. */
function fit(b: Bill, date: string, t: Tx): number | null {
  if (t.direction !== (b.kind === 'bill' ? 'debit' : 'credit')) return null
  const gap = days(t.tx_date) - days(date), weekly = b.cadence === 'weekly'
  if (gap < (weekly ? -2 : -7) || gap > (weekly ? 3 : 10)) return null
  const text = `${t.merchant ?? ''} ${t.raw_narration} ${t.user_note ?? ''}`.toLowerCase()
  const named = (b.name.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).some(w => !COMMON.has(w) && new RegExp(`\\b${w}`).test(text))
  const exact = t.amount === b.amount, close = Math.abs(t.amount - b.amount) <= b.amount * 0.25
  if (!(named && close) && !(exact && t.category === b.category)) return null
  return Math.abs(gap) + (exact ? 0 : 1) + (named ? 0 : 2)
}

/** Works out what is paid: your own ticks first, then payments found in the ledger. One payment settles one bill. */
export function settle(bills: Bill[], marks: BillMark[], txs: Tx[], from: string, to: string, today: string): Due[] {
  const byKey = new Map(marks.filter(m => !m.deleted_at).map(m => [m.bill_id + m.due_date, m]))
  const byId = new Map(txs.map(t => [t.id, t]))
  const dues: Due[] = bills.filter(b => !b.deleted_at)
    .flatMap(bill => dueDates(bill, from, to).map(date => ({ bill, date, mark: byKey.get(bill.id + date), state: 'later' as const })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.bill.name.localeCompare(b.bill.name))
  const used = new Set<string>()
  for (const d of dues) {
    const t = d.mark?.paid && d.mark.tx_id ? byId.get(d.mark.tx_id) : undefined
    if (t) { d.tx = t; used.add(t.id) }
  }
  dues.flatMap(d => (d.tx || (d.mark && (!d.mark.paid || d.mark.atm_cash)) ? [] : txs.map(t => ({ d, t, score: fit(d.bill, d.date, t) }))))
    .filter((c): c is { d: Due; t: Tx; score: number } => c.score !== null)
    .sort((a, b) => a.score - b.score || a.d.date.localeCompare(b.d.date))
    .forEach(({ d, t }) => { if (!d.tx && !used.has(t.id)) { d.tx = t; used.add(t.id) } })
  const soon = addDays(today, 7)
  for (const d of dues) d.state = (d.mark ? d.mark.paid : d.tx) ? 'paid' : d.date < today ? 'overdue' : d.date <= soon ? 'soon' : 'later'
  return dues
}

/** Unpaid bills from the few weeks before a period stay in it until they are dealt with. */
export const inPeriod = (dues: Due[], from: string, to: string, today: string) =>
  dues.filter(d => (d.date >= from && d.date <= to) || (d.state === 'overdue' && d.date < from && from <= today && days(from) - days(d.date) <= 45))

export function totals(txs: Tx[], dues: Due[], transfers: Set<string>, from: string, to: string) {
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)
  const here = txs.filter(t => t.tx_date >= from && t.tx_date <= to)
  const bills = dues.filter(d => d.bill.kind === 'bill'), income = dues.filter(d => d.bill.kind === 'income')
  // Ticked as paid but not in a statement yet: counted now, and by the statement row once it arrives.
  const unseen = (d: Due) => d.state === 'paid' && !d.tx && !d.mark?.atm_cash && d.date >= from && d.date <= to
  const paidAhead = bills.filter(unseen)
  return {
    paidAhead,
    spent: sum(here.filter(t => isSpend(t, transfers)).map(t => t.amount)) + sum(paidAhead.map(d => d.bill.amount)),
    toPay: sum(bills.filter(d => d.state !== 'paid').map(d => d.bill.amount)),
    received: sum(here.filter(t => isEarning(t, transfers)).map(t => t.amount)) + sum(income.filter(unseen).map(d => d.bill.amount)),
    expected: sum(income.filter(d => d.state !== 'paid').map(d => d.bill.amount)),
  }
}

const EVERYDAY = new Set(['Food', 'Groceries', 'Petrol', 'Transit', 'Cash', 'Fees'])
/** Payments seen about once a month, for about the same amount: probably a bill worth tracking. */
export function recurring(txs: Tx[], bills: Bill[], transfers: Set<string>) {
  const by = new Map<string, Tx[]>()
  for (const t of txs) {
    if (!isSpend(t, transfers) || EVERYDAY.has(t.category) || !t.merchant) continue
    by.set(t.merchant.toLowerCase(), [...(by.get(t.merchant.toLowerCase()) ?? []), t])
  }
  return [...by.values()].flatMap(rows => {
    rows.sort((a, b) => a.tx_date.localeCompare(b.tx_date))
    const last = rows.at(-1)!, months = new Set(rows.map(t => t.tx_date.slice(0, 7))).size
    const steady = rows.every(t => Math.abs(t.amount - last.amount) <= last.amount * 0.1)
    const known = bills.some(b => !b.deleted_at && b.name.toLowerCase() === last.merchant!.toLowerCase())
    if (months < 2 || rows.length > months || !steady || known) return []
    return [{ name: last.merchant!, amount: last.amount, category: last.category, due_date: dueDates({ cadence: 'monthly', due_date: last.tx_date }, addDays(last.tx_date, 1), addDays(last.tx_date, 40))[0]! }]
  }).slice(0, 3)
}
