import { describe, expect, it } from 'vitest'
import { layoutDay } from './calendarLayout'
import { monthGrid, weekDays } from './dates'
import { dueDates, inPeriod, recurring, settle, totals } from './bills'
import { categoryFor, DEFAULT_CATEGORIES, nameProblem, namesOf } from './categories'
import { isEarning, isSpend, transferIds } from './ledger'
import { fromPaise, inr, toPaise } from './money'
import { appStats, dayChange, mergeFeed } from '../data/portfolio'
import { categorySlices, percent, REST } from './slices'
import { parseQuickAdd, splitDump } from './quickAdd'
import { bestStreak, completion, level, streak } from './streaks'
import { expenseCutoff, expenseExpired, taskExpired } from './retention'
import type { Tx } from '../data/db'

const now = new Date(2026, 11, 28, 9, 0) // Mon 28 Dec 2026, 09:00
describe('quick add', () => {
  it.each([
    ['Dentist Tue 4pm', { title: 'Dentist', date: '2026-12-29', time: '16:00', durationMin: 60 }],
    ['Gym tomorrow 7am for 45 min', { title: 'Gym', date: '2026-12-29', time: '07:00', durationMin: 45 }],
    ['Pay rent fri', { title: 'Pay rent', date: '2027-01-01', time: undefined, durationMin: undefined }],
    ['Call bank 6pm', { title: 'Call bank', date: '2026-12-28', time: '18:00', durationMin: 60 }],
    ['buy groceries', { title: 'Buy groceries', date: undefined, time: undefined, durationMin: undefined }],
    ['Standup mon 10am', { title: 'Standup', date: '2026-12-28', time: '10:00', durationMin: 60 }],
    ['Standup mon 8am', { title: 'Standup', date: '2027-01-04', time: '08:00', durationMin: 60 }],
    ['call mom on saturday at 10:30', { title: 'Call mom', date: '2027-01-02', time: '10:30', durationMin: 60 }],
    ['Tax docs 5 Jan', { title: 'Tax docs', date: '2027-01-05', time: undefined, durationMin: undefined }],
    ['Trip Dec 31 for 2 hours 12am', { title: 'Trip', date: '2026-12-31', time: '00:00', durationMin: 120 }],
    ['Party 29 Feb', { title: 'Party', date: '2028-02-29', time: undefined, durationMin: undefined }],
    ['Read the sunday-school monograph', { title: 'Read the sunday-school monograph', date: undefined, time: undefined, durationMin: undefined }],
  ])('%s', (text, want) => expect(parseQuickAdd(text, now)).toEqual(want))
  it('crosses month ends', () =>
    expect(parseQuickAdd('x tomorrow', new Date(2027, 1, 28)).date).toBe('2027-03-01'))
  it('keeps the text when only a date was typed', () => expect(parseQuickAdd('tomorrow', now).title).toBe('tomorrow'))
  it('splits a dump', () =>
    expect(splitDump('gym tomorrow at 7am, check Kite and Binance, and call mom.\n\nmilk')).toEqual(
      ['gym tomorrow at 7am', 'check Kite and Binance', 'call mom', 'milk']))
})
it('week runs Monday to Sunday across the year', () => {
  expect(weekDays('2027-01-03')[0]).toBe('2026-12-28')
  expect(weekDays('2026-12-28')[6]).toBe('2027-01-03')
})
it('money never uses floats', () => {
  expect(toPaise('1,234.5')).toBe(123450)
  expect(toPaise('0.29')).toBe(29)
  expect(toPaise('-5.00')).toBe(-500)
  expect(toPaise('1e5')).toBeNull()
  expect(fromPaise(5)).toBe('0.05')
  expect(inr(48250000)).toBe('₹4,82,500')
})
it('streaks', () => {
  expect(streak('daily', ['2026-12-27', '2026-12-26'], '2026-12-28')).toBe(2)
  expect(streak('daily', ['2026-12-28', '2026-12-26'], '2026-12-28')).toBe(1)
  expect(streak('weekly', ['2026-12-20', '2026-12-28'], '2026-12-30')).toBe(1)
  expect(streak('monthly', ['2026-12-01', '2026-11-30', '2026-10-09'], '2027-01-05')).toBe(3)
  expect([level(0, 4), level(1, 4), level(2, 4), level(4, 4), level(0, 0)]).toEqual([0, 1, 2, 3, 0])
})
it('overlap layout', () => {
  const t = (scheduled_time: string, duration_min: number) => ({ scheduled_time, duration_min })
  const r = layoutDay([t('09:00', 120), t('10:00', 60), t('11:00', 60), t('23:30', 90)])
  expect(r.map(b => [b.col, b.cols])).toEqual([[0, 2], [1, 2], [0, 1], [0, 1]])
  expect(r[3]!.end).toBe(1440)
})
it('spending rule', () => {
  const tx = (id: string, o = {}) => ({ id, direction: 'debit', flow: 'expense', ...o }) as never
  const ids = transferIds([
    { out_tx_id: 'a', in_tx_id: 'b', status: 'auto' },
    { out_tx_id: 'c', in_tx_id: null, status: 'suggested' },
  ] as never)
  expect(isSpend(tx('a'), ids)).toBe(false)
  expect(isSpend(tx('c'), ids)).toBe(true) // only suggested: still counts
  expect(isSpend(tx('atm'), ids)).toBe(true)
  expect(isSpend(tx('d', { flow: 'cash_detail' }), ids)).toBe(false)
  expect(isSpend(tx('e', { direction: 'credit', flow: 'income' }), ids)).toBe(false)
})

it('earnings leave out refunds and own transfers', () => {
  const tx = (id: string, flow: string) => ({ id, direction: 'credit', flow }) as never
  const ids = transferIds([{ out_tx_id: 'a', in_tx_id: 'b', status: 'auto' }] as never)
  expect(['income', 'refund'].map(f => isEarning(tx('x', f), ids))).toEqual([true, false])
  expect(isEarning(tx('b', 'income'), ids)).toBe(false)
})
it('groups', () => {
  expect(namesOf(DEFAULT_CATEGORIES, 'expense').map(c => c.name)).toContain('Petrol')
  expect(namesOf(DEFAULT_CATEGORIES, 'income').map(c => c.name)).toEqual(['Refunds', 'Salary', 'Interest', 'Other income'])
  expect(nameProblem(DEFAULT_CATEGORIES, 'expense', ' petrol ')).toBeTruthy()
  expect(nameProblem(DEFAULT_CATEGORIES, 'income', 'Petrol')).toBeNull()
  expect(nameProblem(DEFAULT_CATEGORIES, 'expense', 'petrol', DEFAULT_CATEGORIES[2]!.id)).toBeNull()
})

it('month grid covers whole weeks', () => {
  const g = monthGrid('2026-12-28')
  expect([g[0], g.at(-1), g.length]).toEqual(['2026-11-30', '2027-01-03', 35])
  expect(monthGrid('2027-02-10').length).toBe(28)
})
it('best streak and completion', () => {
  expect(bestStreak('daily', ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-10'])).toBe(3)
  expect(bestStreak('daily', [])).toBe(0)
  expect(completion('daily', ['2026-12-27', '2026-12-28', '2026-11-01'], '2026-12-25', '2026-12-28')).toEqual({ done: 2, of: 4 })
  expect(completion('weekly', ['2026-12-28', '2026-12-29'], '2026-12-20', '2026-12-30')).toEqual({ done: 1, of: 3 })
})

const bill = (over: object = {}) => ({ id: 'b1', kind: 'bill', name: 'Electricity', amount: 25000, category: 'Bills', cadence: 'monthly', due_date: '2026-12-19', ...over }) as never
const pay = (id: string, tx_date: string, amount: number, merchant: string, over: object = {}) =>
  ({ id, tx_date, amount, merchant, raw_narration: merchant, direction: 'debit', flow: 'expense', category: 'Other', source: 'statement', ...over }) as never

it('monthly bills on the 31st fall on the last day of short months', () => {
  expect(dueDates({ cadence: 'monthly', due_date: '2026-12-31' }, '2027-02-01', '2027-04-30')).toEqual(['2027-02-28', '2027-03-31', '2027-04-30'])
  expect(dueDates({ cadence: 'weekly', due_date: '2026-12-01' }, '2026-12-10', '2026-12-25')).toEqual(['2026-12-15', '2026-12-22'])
  expect(dueDates({ cadence: 'once', due_date: '2026-12-01' }, '2027-01-01', '2027-01-31')).toEqual([])
})
it('a bill ticks itself from the statement, once', () => {
  const two = [bill(), bill({ id: 'b2', name: 'Water' })]
  const d = settle(two, [], [pay('t1', '2026-12-18', 27000, 'Electricity Board')], '2026-12-01', '2026-12-31', '2026-12-28')
  expect(d.map(x => [x.bill.name, x.state, x.tx?.id])).toEqual([['Electricity', 'paid', 't1'], ['Water', 'overdue', undefined]])
  // An unrelated payment of another size is not taken for it.
  expect(settle([bill()], [], [pay('t2', '2026-12-19', 90000, 'Electricity Board')], '2026-12-01', '2026-12-31', '2026-12-28')[0]!.tx).toBeUndefined()
  // Saying it is not paid overrides the match.
  const no = { bill_id: 'b1', due_date: '2026-12-19', paid: false } as never
  expect(settle([bill()], [no], [pay('t1', '2026-12-18', 25000, 'Electricity')], '2026-12-01', '2026-12-31', '2026-12-28')[0]!.state).toBe('overdue')
})
it('a bill ticked as paid counts once, before and after its statement row', () => {
  const tick = { bill_id: 'b1', due_date: '2026-12-19', paid: true, atm_cash: false } as never
  const total = (txs: never[], marks: never[] = [tick]) => {
    const dues = settle([bill()], marks, txs, '2026-12-01', '2026-12-31', '2026-12-28')
    return totals(txs, dues, new Set(), '2026-12-01', '2026-12-31')
  }
  expect(total([])).toMatchObject({ spent: 25000, toPay: 0 })
  expect(total([pay('t1', '2026-12-20', 25000, 'Electricity')])).toMatchObject({ spent: 25000, toPay: 0 })
  expect(total([], [{ bill_id: 'b1', due_date: '2026-12-19', paid: true, atm_cash: true } as never]).spent).toBe(0)
  expect(total([], [])).toMatchObject({ spent: 0, toPay: 25000 })
})
it('overdue bills carry into the next month, and monthly repeats are suggested', () => {
  const dues = settle([bill()], [], [], '2026-11-01', '2027-02-28', '2027-01-05')
  expect(inPeriod(dues, '2027-01-01', '2027-01-31', '2027-01-05').map(d => d.date)).toEqual(['2026-12-19', '2027-01-19'])
  const net = [pay('a', '2026-11-03', 6000, 'Netflix'), pay('b', '2026-12-03', 6000, 'Netflix'), pay('c', '2026-12-04', 100, 'Zepto', { category: 'Groceries' })]
  expect(recurring(net, [], new Set())).toEqual([{ name: 'Netflix', amount: 6000, category: 'Other', due_date: '2027-01-03' }])
  expect(recurring(net, [bill({ name: 'netflix' })], new Set())).toEqual([])
})
it('typed names are grouped like statement rows', () => {
  expect(['petrol fill', 'coffee', 'ola', 'cola', 'zzz'].map(n => categoryFor(n, DEFAULT_CATEGORIES, 'expense'))).toEqual(['Petrol', 'Food', 'Transit', 'Other', 'Other'])
})

it('pie slices run from the biggest group to the smallest and fold the rest', () => {
  const few = categorySlices([['Food', 500], ['Bills', 900], ['Petrol', 100]])
  expect(few.map(s => s.label)).toEqual(['Bills', 'Food', 'Petrol'])
  expect(few[0]!.color).toBe('var(--color-chart-1)')
  const groups = ['Food', 'Groceries', 'Petrol', 'Transit', 'Shopping', 'Bills', 'Health'].map((c, i) => [c, 100 + i] as const)
  const many = categorySlices(groups)
  expect(many.length).toBe(5)
  expect(many.at(-1)!.label).toBe(REST)
  expect(many.reduce((n, s) => n + s.value, 0)).toBe(groups.reduce((n, g) => n + g[1], 0))
  expect(new Set(many.map(s => s.color)).size).toBe(many.length)
  expect(percent(1, 1000)).toBe('<1%')
})

it('a failed update keeps the last holdings and their time', () => {
  const old = { status: 'ok' as const, as_of: '2026-12-27T10:00:00Z', holdings: [{ symbol: 'INFY', name: 'INFY', asset_class: 'stock' as const, units: 1, current_price: 100, avg_price: 90, prev_price: null }] }
  const after = mergeFeed(old, { status: 'login_required' }, '2026-12-28T10:00:00Z')
  expect(after.holdings!.length).toBe(1)
  expect(after.as_of).toBe(old.as_of)
  expect(mergeFeed(old, { status: 'not_configured' }, 'x').holdings).toBeUndefined()
  expect(mergeFeed(old, { status: 'ok', holdings: [] }, '2026-12-28T10:00:00Z').holdings!.length).toBe(0)
})

it('24-hour profit or loss counts only holdings with an earlier price', () => {
  const day = dayChange([{ units: 2, price: 110, prev: 100 }, { units: 1, price: 90, prev: 100 }, { units: 5, price: 10, prev: null }])
  expect(day).toEqual({ change: 1000, before: 30000, missing: 1, known: 2 })
})

it('app stats leave out what the app does not tell', () => {
  const rows = [
    { name: 'A', units: 2, price: 110, prev: 100, avg: 80, value: 22000 },
    { name: 'B', units: 1, price: 90, prev: 100, avg: null, value: 9000 },
  ]
  const s = appStats(rows)
  expect(s.value).toBe(31000)
  expect(s.overall).toEqual({ invested: 16000, change: 6000, priced: 1 })
  expect([s.best!.name, s.worst!.name]).toEqual(['A', 'B'])
  expect(appStats([rows[1]!]).overall).toBeNull()
})

describe('what gets erased', () => {
  const task = (more: object) => ({ id: 'a', title: 't', is_done: true, done_at: '2026-12-27T10:00:00', ...more })
  it('clears only finished, unsaved tasks from earlier days', () => {
    const day = '2026-12-28'
    expect(taskExpired(task({}), day)).toBe(true)
    expect(taskExpired(task({ saved: true }), day)).toBe(false)
    expect(taskExpired(task({ is_done: false, done_at: null, scheduled_date: '2026-01-01' }), day)).toBe(false)
    expect(taskExpired(task({ done_at: '2026-12-28T00:10:00' }), day)).toBe(false)
    expect(taskExpired(task({ scheduled_date: '2026-12-30' }), day)).toBe(false)
  })
  it('erases expenses dated before the same day last year, never earnings', () => {
    expect(expenseCutoff('2026-12-28')).toBe('2025-12-28')
    expect(expenseCutoff('2028-02-29')).toBe('2027-02-28')
    const tx = (tx_date: string, direction: 'debit' | 'credit') => ({ tx_date, direction }) as Tx
    expect(expenseExpired(tx('2025-12-27', 'debit'), '2026-12-28')).toBe(true)
    expect(expenseExpired(tx('2025-12-28', 'debit'), '2026-12-28')).toBe(false)
    expect(expenseExpired(tx('2020-01-01', 'credit'), '2026-12-28')).toBe(false)
  })
})
