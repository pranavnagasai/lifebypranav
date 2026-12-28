'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useState, type ReactNode } from 'react'
import { db, type Bill, type Tx, type TxLink } from '../data/db'
import { create, remove, restore, setBudget, update } from '../data/repo'
import { inPeriod, recurring, settle, totals, type Due } from '../domain/bills'
import { kindOf, type Kind } from '../domain/categories'
import { addDays, addMonths, fmtDay, fmtFull, fmtMonth, monthStart, parseIso, weekStart } from '../domain/dates'
import { activeLink, isEarning, isSpend, transferIds } from '../domain/ledger'
import { fromPaise, inr, inrWhole, toPaise } from '../domain/money'
import { categorySlices, REST } from '../domain/slices'
import { useAddAction } from '../shell/addAction'
import { Donut } from '../ui/Donut'
import { Button, Card, cx, Field, inputClass, Page, Segmented, Sheet, showToast, useNow } from '../ui/kit'
import { AddSheet, QuickAdd } from './AddSheet'
import { BillSheet, DueRow, newBill, NextDue, type BillDraft } from './Bills'
import { CategorySelect, GroupsSheet } from './Groups'
import ImportSheet from './ImportSheet'

type Open = 'import' | 'budget' | 'groups' | null
type Tab = 'overview' | 'spending' | 'bills' | 'income'
const sumOf = (ns: number[]) => ns.reduce((a, b) => a + b, 0)

export default function Money({ active, tab, setTab }: { active: boolean; tab: Tab; setTab: (t: Tab) => void }) {
  const now = useNow()
  const today = now.date
  const [span, setSpan] = useState<'month' | 'week'>('month')
  const [anchor, setAnchor] = useState(today)
  const [bank, setBank] = useState('All')
  const [cat, setCat] = useState<string | null>(null)
  const [sheet, setSheet] = useState<Open>(null)
  const [add, setAdd] = useState<{ kind: Kind; start?: { amount: string; name: string } } | null>(null)
  const [billSheet, setBillSheet] = useState<{ draft: BillDraft; bill?: Bill; due?: Due } | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const from = span === 'month' ? monthStart(anchor) : weekStart(anchor)
  const to = span === 'month' ? addDays(addMonths(anchor, 1), -1) : addDays(from, 6)

  const data = useLiveQuery(async () => {
    const [txs, links, accounts, budgets, latest, bills, marks] = await Promise.all([
      // Wider than the period: bills look back for their payments and repeats.
      db.transactions.where('tx_date').between(addMonths(from, -4), addMonths(to, 2), true, false).toArray(),
      db.transaction_links.toArray(), db.accounts.toArray(), db.budgets.toArray(), db.transactions.orderBy('tx_date').last(),
      db.bills.toArray(), db.bill_marks.toArray(),
    ])
    return {
      txs: txs.filter(t => !t.deleted_at), gone: txs.filter(t => t.deleted_at && !t.merged_into),
      links: links.filter(l => !l.deleted_at), accounts: new Map(accounts.map(a => [a.id, a])), latest: latest?.tx_date,
      budgets: budgets.filter(b => !b.deleted_at), bills: bills.filter(b => !b.deleted_at), marks,
    }
  }, [from, to])

  const v = useMemo(() => {
    if (!data) return null
    const transfers = transferIds(data.links)
    const budget = data.budgets.filter(b => b.month <= monthStart(from)).sort((a, b) => b.month.localeCompare(a.month))[0]?.amount
    const all = settle(data.bills, data.marks, data.txs.filter(t => !transfers.has(t.id)), addDays(from, -62), addDays(to, 40), today)
    const dues = inPeriod(all, from, to, today)
    const t = totals(data.txs, dues, transfers, from, to)
    const total = (span === 'month' ? budget : undefined) ?? t.received + t.expected
    const left = span === 'month' && total ? total - t.spent - t.toPay : null
    // Compare like with like: the same number of days of the month before.
    const through = today < from ? null : today > to ? to : today
    let change: number | null = null
    if (span === 'month' && through) {
      const prev = addMonths(from, -1), upto = through === to ? addDays(from, -1) : addDays(prev, parseIso(through).getDate() - 1)
      const spentIn = (a: string, b: string) => sumOf(data.txs.filter(x => x.tx_date >= a && x.tx_date <= b && isSpend(x, transfers)).map(x => x.amount))
      const before = spentIn(prev, upto)
      if (before) change = spentIn(from, through) - before
    }
    const inBank = (x: Tx) => bank === 'All' || data.accounts.get(x.account_id)?.bank === bank
    const here = (x: Tx) => x.tx_date >= from && x.tx_date <= to
    const order = (a: Tx, b: Tx) => b.tx_date.localeCompare(a.tx_date) || (b.stmt_seq ?? 0) - (a.stmt_seq ?? 0)
    const out = data.txs.filter(x => here(x) && inBank(x) && x.direction === 'debit')
    const counted = out.filter(x => isSpend(x, transfers))
    const by = new Map<string, number>()
    for (const x of counted) by.set(x.category, (by.get(x.category) ?? 0) + x.amount)
    // Bills ticked as paid have no statement row yet, so they join their group here.
    if (bank === 'All') for (const d of t.paidAhead) by.set(d.bill.category, (by.get(d.bill.category) ?? 0) + d.bill.amount)
    const ids = new Set(data.txs.filter(here).map(x => x.id))
    // The pies cover every account, whatever the list below is filtered to.
    const every = new Map<string, number>()
    for (const x of data.txs) if (here(x) && isSpend(x, transfers)) every.set(x.category, (every.get(x.category) ?? 0) + x.amount)
    for (const d of t.paidAhead) every.set(d.bill.category, (every.get(d.bill.category) ?? 0) + d.bill.amount)
    // Deleted rows stay in their list, crossed out, but are in no total.
    const gone = data.gone.filter(x => here(x) && inBank(x))
    return {
      transfers, budget, dues, total, left, change, ...t,
      bills: dues.filter(d => d.bill.kind === 'bill'), incomeDues: dues.filter(d => d.bill.kind === 'income'),
      groups: [...by].sort((a, b) => b[1] - a[1]),
      every: [...every],
      spending: [...out.filter(x => !cat || (x.category === cat && isSpend(x, transfers))), ...(cat ? [] : gone.filter(x => x.direction === 'debit'))].sort(order),
      incoming: [...data.txs.filter(x => here(x) && x.direction === 'credit'), ...data.gone.filter(x => here(x) && x.direction === 'credit')].sort(order),
      earned: sumOf(data.txs.filter(x => here(x) && isEarning(x, transfers)).map(x => x.amount)),
      refunds: sumOf(data.txs.filter(x => here(x) && x.flow === 'refund').map(x => x.amount)),
      spentToday: sumOf(data.txs.filter(x => x.tx_date === today && isSpend(x, transfers)).map(x => x.amount)),
      entries: counted.length,
      ask: data.links.filter(l => l.status === 'suggested' && l.out_tx_id && ids.has(l.out_tx_id)),
      suggestions: recurring(data.txs, data.bills, transfers),
    }
  }, [data, from, to, span, bank, cat, today])
  useAddAction(active, tab === 'bills' ? 'Add bill' : tab === 'income' ? 'Add cash received' : 'Add expense', () => {
    if (tab === 'bills') setBillSheet({ draft: newBill('bill', today) })
    else setAdd({ kind: tab === 'income' ? 'income' : 'expense' })
  })
  if (!data || !v) return null

  const open = data.txs.find(t => t.id === openId)
  const name = (t?: Tx) => (t && data.accounts.get(t.account_id)?.name) || 'your other account'
  const linkOf = (t: Tx) => data.links.find(l => activeLink(l) && (l.out_tx_id === t.id || l.in_tx_id === t.id))
  const byId = new Map(data.txs.map(t => [t.id, t]))
  const step = (n: number) => { setAnchor(span === 'month' ? addMonths(anchor, n) : addDays(anchor, 7 * n)); setCat(null) }
  const periodName = span === 'month' ? fmtMonth(from) : `${fmtDay(from)} – ${fmtDay(to)}`
  const thisPeriod = today >= from && today <= to
  const daysLeft = thisPeriod && span === 'month' ? parseIso(to).getDate() - parseIso(today).getDate() + 1 : 0
  const openDue = (d: Due) => setBillSheet({ draft: d.bill, bill: d.bill, due: d })
  const unpaid = v.bills.filter(d => d.state !== 'paid')
  const nextIncome = v.incomeDues.find(d => d.state !== 'paid')
  const bar = Math.max(v.total, v.spent + v.toPay, 1)

  /** One line of the ledger, used by both Spending and Income. */
  const rows = (list: Tx[], empty: string) => {
    let last = ''
    return !list.length ? <p className="p-4 text-sm text-dim">{empty}</p> : (
      <ul>
        {list.map(t => {
          const link = linkOf(t), head = t.tx_date !== last
          last = t.tx_date
          const other = link && byId.get((link.out_tx_id === t.id ? link.in_tx_id : link.out_tx_id) ?? '')
          const label = link ? (t.direction === 'debit' ? `${name(t)} → ${name(other)}` : `${name(other)} → ${name(t)}`) : (t.merchant ?? t.raw_narration)
          const why = link ? 'Own transfer · not counted' : t.flow === 'cash_detail' ? 'From ATM cash · already counted'
            : t.user_note || (t.awaiting_statement ? 'Waiting for your statement' : t.flow === 'refund' ? 'Refund · not counted as earnings' : t.direction === 'debit' ? 'Why? Tap to add a reason' : 'What for? Tap to add')
          return (
            <li key={t.id} className="row">
              {head && <h3 className="num border-y border-line bg-solid px-4 py-1.5 text-xs text-dim">{t.tx_date === today ? 'Today' : t.tx_date === addDays(today, -1) ? 'Yesterday' : fmtFull(t.tx_date)}</h3>}
              {t.deleted_at ? (
                <div className={cx('flex min-h-14 items-center gap-2 px-4 py-1 text-dim', !head && 'border-t border-line')}>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm line-through">{t.merchant ?? t.raw_narration}</span><span className="block text-xs">Deleted · not counted</span></span>
                  <span className="num text-sm line-through">{inr(t.amount)}</span>
                  <Button className="shrink-0 px-3" onClick={() => void restore('transactions', t.id)}>Add back</Button>
                </div>
              ) : (
                <button type="button" onClick={() => setOpenId(t.id)} className={cx('flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left', !head && 'border-t border-line', link && 'text-dim')}>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm">{label}</span><span className="block truncate text-xs text-dim">{why}</span></span>
                  <span className="text-right"><span className="num block text-sm">{t.direction === 'credit' && '+ '}{inr(t.amount)}</span><span className="block text-xs text-dim">{t.category}</span></span>
                </button>
              )}
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <Page>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-1 items-center justify-between gap-1 md:flex-none">
          <Button aria-label={`Previous ${span}`} onClick={() => step(-1)}>‹</Button>
          <span className="min-w-36 text-center text-sm font-semibold">{periodName}</span>
          <Button aria-label={`Next ${span}`} onClick={() => step(1)}>›</Button>
        </div>
        <div className="w-40 md:ml-auto"><Segmented value={span} onChange={s => { setSpan(s); setCat(null); setAnchor(today >= from && today <= to ? today : from) }} options={[['month', 'Month'], ['week', 'Week']]} /></div>
        <Button kind="primary" className="hidden md:block" onClick={() => setAdd({ kind: 'expense' })}>+ Expense</Button>
      </div>

      {tab === 'overview' && <>
      <Card className="mb-3 space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-xs text-dim">{v.left === null ? `Spent ${span === 'month' ? `in ${fmtMonth(from)}` : 'this week'}` : v.left < 0 ? `Over in ${fmtMonth(from)} by` : `Left in ${fmtMonth(from)}`}</p>
            <p className="num text-4xl font-bold">{inr(Math.abs(v.left ?? v.spent))}</p>
            {v.left !== null && v.left > 0 && daysLeft > 0 && <p className="text-xs text-dim">≈ <b className="num text-ink">{inrWhole(Math.round(v.left / daysLeft))} a day</b> until {fmtDay(to)}</p>}
          </div>
          {v.change !== null && <p className="rounded-full border border-line px-3 py-1.5 text-xs">{v.change <= 0 ? '↘' : '↗'} {inrWhole(Math.abs(v.change))} {v.change <= 0 ? 'less' : 'more'} than {fmtMonth(addMonths(from, -1)).split(' ')[0]}</p>}
        </div>
        <div>
          <div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-soft" aria-hidden>
            <span className="bg-accent" style={{ width: `${(v.spent / bar) * 100}%` }} /><span className="bg-accent-soft" style={{ width: `${(v.toPay / bar) * 100}%` }} />
          </div>
          <p className="mt-2 flex flex-wrap gap-x-4 text-xs text-dim">
            <span><i className="mr-1 inline-block size-2 rounded-full bg-accent" />Spent <b className="num text-ink">{inr(v.spent)}</b></span>
            <span><i className="mr-1 inline-block size-2 rounded-full bg-accent-soft" />Still to pay <b className="num text-ink">{inr(v.toPay)}</b></span>
            {v.left !== null && <span><i className="mr-1 inline-block size-2 rounded-full bg-soft ring-1 ring-dim/40" />{v.budget ? 'Budget' : 'Income'} <b className="num text-ink">{inr(v.total)}</b></span>}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 md:flex">
          <Button kind="primary" className="md:hidden" onClick={() => setAdd({ kind: 'expense' })}>+ Expense</Button>
          <Button className="border-dashed" onClick={() => setSheet('import')}>Upload statement</Button>
          {span === 'month' && <Button kind="ghost" className="col-span-2 md:ml-auto" onClick={() => setSheet('budget')}>{v.budget ? `Budget ${inrWhole(v.budget)} · change` : 'Set a budget'}</Button>}
        </div>
      </Card>

      <div className="mb-3 grid gap-3 md:grid-cols-2">
        <Card className="p-4">
          <h2 className="mb-2 text-xs uppercase tracking-wide text-dim">Spent and earned · {periodName}</h2>
          {v.spent + v.received > 0 ? (
            <Donut title="Spent and earned" format={inrWhole}
              total={v.received ? { label: v.received >= v.spent ? 'Saved' : 'Over by', value: inrWhole(Math.abs(v.received - v.spent)) } : { label: 'Spent', value: inrWhole(v.spent) }}
              slices={[{ label: 'Spent', value: v.spent, color: 'var(--color-chart-1)' }, { label: 'Earned', value: v.received, color: 'var(--color-chart-4)' }]} />
          ) : <p className="py-6 text-sm text-dim">Nothing spent or earned in {periodName}.</p>}
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 text-xs uppercase tracking-wide text-dim">Spending by group · {periodName}</h2>
          {v.every.length > 0 ? (
            <Donut title="Spending by group" format={inrWhole} total={{ label: 'Spent', value: inrWhole(v.spent) }} picked={cat}
              slices={categorySlices(v.every)}
              onPick={label => {
                if (label === REST) return setTab('spending')
                setBank('All')
                setCat(cat === label ? null : label)
                // Wide screens show the list right below; a phone needs to move to it.
                if (!matchMedia('(min-width: 1024px)').matches) setTab('spending')
              }} />
          ) : <p className="py-6 text-sm text-dim">No spending in {periodName}. Upload a statement or add an expense.</p>}
        </Card>
      </div>
      </>}

      {v.ask.length > 0 && (
        <Card className="mb-3">
          <h2 className="px-4 pt-3 text-sm font-semibold">Move between your own accounts?</h2>
          <p className="px-4 pt-1 text-xs text-dim">These count as spending until you say yes.</p>
          <ul className="divide-y divide-line">{v.ask.map(l => <Ask key={l.id} link={l} out={byId.get(l.out_tx_id!)!} into={l.in_tx_id ? byId.get(l.in_tx_id) : undefined} name={name} />)}</ul>
        </Card>
      )}

      <div className={cx('grid items-start gap-3', tab === 'overview' ? 'lg:grid-cols-3' : 'mx-auto max-w-2xl')}>
        <Panel wide={tab === 'overview'} show={tab === 'spending'} title="Spending" amount={v.spent} note={<>{thisPeriod && <>today <b className="num text-ink">{inr(v.spentToday)}</b> · </>}{v.entries} {v.entries === 1 ? 'entry' : 'entries'}{v.paidAhead.length > 0 && ` · ${v.paidAhead.length} paid bill${v.paidAhead.length > 1 ? 's' : ''} not in a statement yet`}</>} onAdd={() => setAdd({ kind: 'expense' })} addLabel="Add expense">
          <div className="space-y-3 px-4 pb-3">
            <QuickAdd today={today} onCheck={start => setAdd({ kind: 'expense', start })} />
            <div role="group" aria-label="Account" className="flex gap-1">
              {[['All', 'All'], ['SBI', 'SBI'], ['AXIS', 'Axis'], ['CASH', 'Typed']].map(([k, l]) => (
                <button key={k} type="button" aria-pressed={bank === k} onClick={() => { setBank(k!); setCat(null) }} className={cx('min-h-11 flex-1 rounded-full border text-sm', bank === k ? 'border-ink bg-ink font-semibold text-inv' : 'border-line')}>{l}</button>
              ))}
            </div>
            {v.groups.length > 0 && (
              <ul aria-label="Spending by group">
                {v.groups.map(([c, n]) => (
                  <li key={c}><button type="button" aria-pressed={cat === c} onClick={() => setCat(cat === c ? null : c)} className={cx('block min-h-11 w-full text-left text-xs', cat && cat !== c && 'opacity-40')}>
                    <span className="flex justify-between gap-2"><span>{c}</span><span className="num">{inr(n)}</span></span>
                    <span className="mt-1 block h-1 rounded-full bg-soft"><span className="block h-1 rounded-full bg-accent" style={{ width: `${(n / v.groups[0]![1]) * 100}%` }} /></span>
                  </button></li>
                ))}
              </ul>
            )}
            <Button kind="ghost" className="-mx-3" onClick={() => setSheet('groups')}>Edit groups</Button>
          </div>
          {rows(v.spending, `No expenses in ${cat ?? periodName}.`)}
          {!v.spending.length && !cat && data.latest && data.latest < from && <Button className="mx-4 mb-3" onClick={() => setAnchor(data.latest!)}>Go to {fmtMonth(data.latest)}</Button>}
        </Panel>

        <Panel wide={tab === 'overview'} show={tab === 'bills'} title="Bills" amount={v.toPay} suffix="ahead" note={v.bills.length ? `${v.bills.length - unpaid.length} of ${v.bills.length} paid` : 'Nothing due'} onAdd={() => setBillSheet({ draft: newBill('bill', today) })} addLabel="Add bill">
          {unpaid[0] && <div className="px-4 pb-3"><NextDue d={unpaid[0]} today={today} onOpen={() => openDue(unpaid[0]!)} /></div>}
          {!data.bills.some(b => b.kind === 'bill') && <p className="px-4 pb-3 text-sm text-dim">Add rent, electricity, subscriptions or EMIs with +. They tick themselves when your statement shows the payment.</p>}
          {([['Overdue', 'overdue'], ['Soon', 'soon'], ['Later', 'later'], ['Paid', 'paid']] as const).map(([label, state]) => {
            const list = v.bills.filter(d => d.state === state)
            return list.length > 0 && <section key={state}><h3 className="num border-y border-line bg-solid px-4 py-1.5 text-xs text-dim">{label}</h3><ul>{list.map(d => <DueRow key={d.bill.id + d.date} d={d} today={today} onOpen={() => openDue(d)} />)}</ul></section>
          })}
          {v.suggestions.length > 0 && (
            <section>
              <h3 className="num border-y border-line bg-solid px-4 py-1.5 text-xs text-dim">Looks like a bill</h3>
              <ul>{v.suggestions.map(s => (
                <li key={s.name} className="flex min-h-14 items-center gap-2 border-t border-line px-4 first:border-t-0">
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm">{s.name}</span><span className="block text-xs text-dim">About monthly</span></span>
                  <span className="num text-sm">{inr(s.amount)}</span>
                  <Button className="px-3" onClick={() => setBillSheet({ draft: { kind: 'bill', cadence: 'monthly', ...s } })}>Track</Button>
                </li>
              ))}</ul>
            </section>
          )}
        </Panel>

        <Panel wide={tab === 'overview'} show={tab === 'income'} title="Income" amount={v.received + v.expected} note={<>received <b className="num text-ink">{inr(v.received)}</b>{v.expected > 0 && <> · expecting <b className="num text-ink">{inr(v.expected)}</b></>}</>} onAdd={() => setBillSheet({ draft: newBill('income', today) })} addLabel="Add expected income">
          {nextIncome && <div className="px-4 pb-3"><NextDue d={nextIncome} today={today} onOpen={() => openDue(nextIncome)} /></div>}
          {!data.bills.some(b => b.kind === 'income') && <p className="px-4 pb-3 text-sm text-dim">Add your salary or other expected money with +, to see what is left before it arrives.</p>}
          {v.incomeDues.length > 0 && <section><h3 className="num border-y border-line bg-solid px-4 py-1.5 text-xs text-dim">Expected</h3><ul>{v.incomeDues.map(d => <DueRow key={d.bill.id + d.date} d={d} today={today} onOpen={() => openDue(d)} />)}</ul></section>}
          <div className="flex items-center justify-between border-t border-line px-4">
            <h3 className="text-xs text-dim">Received{v.refunds > 0 && ` · ${inr(v.refunds)} of refunds is not earnings`}</h3>
            <Button kind="ghost" className="-mr-3" onClick={() => setAdd({ kind: 'income' })}>+ Cash received</Button>
          </div>
          {rows(v.incoming, `Nothing received in ${periodName}.`)}
        </Panel>
      </div>

      {sheet === 'import' && <ImportSheet onClose={() => setSheet(null)} onDone={d => { setSheet(null); setAnchor(d) }} />}
      {sheet === 'groups' && <GroupsSheet initial="expense" onClose={() => { setSheet(null); setCat(null) }} />}
      {sheet === 'budget' && <BudgetSheet month={monthStart(from)} amount={v.budget} onClose={() => setSheet(null)} />}
      {add && <AddSheet kind={add.kind} start={add.start} today={today} onClose={() => setAdd(null)} />}
      {billSheet && <BillSheet {...billSheet} today={today} txs={data.txs.filter(t => !v.transfers.has(t.id))} onClose={() => setBillSheet(null)} />}
      {open && <TxSheet key={open.id} tx={open} link={linkOf(open)} account={name(open)} onClose={() => setOpenId(null)} />}
    </Page>
  )
}

/** One of the three money columns. The overview shows all three on a wide screen; otherwise only the chosen one. */
function Panel({ wide, show, title, amount, suffix, note, onAdd, addLabel, children }: { wide: boolean; show: boolean; title: string; amount: number; suffix?: string; note: ReactNode; onAdd: () => void; addLabel: string; children: ReactNode }) {
  return (
    <Card className={cx('overflow-hidden', !show && (wide ? 'hidden lg:block' : 'hidden'))}>
      <div className="flex items-start justify-between gap-2 p-4 pb-3">
        <div>
          <h2 className="text-xs uppercase tracking-wide text-dim">{title}</h2>
          <p className="num text-2xl font-bold">{inr(amount)}{suffix && <span className="ml-1 text-xs font-normal text-dim">{suffix}</span>}</p>
          <p className="text-xs text-dim">{note}</p>
        </div>
        <Button aria-label={addLabel} className="size-11 shrink-0 rounded-full px-0 text-lg" onClick={onAdd}>+</Button>
      </div>
      {children}
    </Card>
  )
}

function Ask({ link, out, into, name }: { link: TxLink; out: Tx; into?: Tx; name: (t?: Tx) => string }) {
  const answer = (status: 'confirmed' | 'rejected') => void update('transaction_links', link.id, { status })
  return (
    <li className="flex items-center gap-2 px-4 py-2">
      <div className="min-w-0 flex-1"><p className="num text-sm">{inr(out.amount)} · {fmtDay(out.tx_date)}</p>
        <p className="truncate text-xs text-dim">{link.matched_by === 'own_name' && !into ? `${name(out)} → sent to your own name` : `${name(out)} → ${name(into)}`}</p></div>
      <Button onClick={() => answer('rejected')}>No</Button>
      <Button kind="primary" onClick={() => answer('confirmed')}>Yes</Button>
    </li>
  )
}

function TxSheet({ tx, link, account, onClose }: { tx: Tx; link?: TxLink; account: string; onClose: () => void }) {
  const [f, set] = useState({ merchant: tx.merchant ?? tx.raw_narration, user_note: tx.user_note ?? '', category: tx.category, location_label: tx.location_label ?? '' })
  return (
    <Sheet title={inr(tx.amount)} onClose={onClose}>
      <div className="space-y-1 text-sm"><p className="text-dim">{account} · {fmtFull(tx.tx_date)}</p>
        {tx.source === 'statement' && <p className="num break-all text-xs text-dim">{tx.raw_narration}</p>}</div>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        await update('transactions', tx.id, { merchant: f.merchant.trim(), user_note: f.user_note.trim() || null, category: f.category, location_label: f.location_label.trim() || null, is_reviewed: true })
        onClose()
      }}>
        <Field label="Name"><input className={inputClass} required maxLength={120} value={f.merchant} onChange={e => set({ ...f, merchant: e.target.value })} /></Field>
        <Field label={tx.direction === 'debit' ? 'Why did I spend this?' : 'What was this for?'}><input className={inputClass} maxLength={500} value={f.user_note} onChange={e => set({ ...f, user_note: e.target.value })} placeholder={tx.direction === 'debit' ? 'Dinner with team' : 'December salary'} /></Field>
        <Field label="Group"><CategorySelect kind={kindOf(tx.direction)} value={f.category} onChange={category => set({ ...f, category })} /></Field>
        <Field label="Where (optional)"><input className={inputClass} maxLength={120} value={f.location_label} onChange={e => set({ ...f, location_label: e.target.value })} /></Field>
        {link ? <Button className="w-full" onClick={async () => { await update('transaction_links', link.id, { status: 'rejected' }); onClose() }}>Not a transfer, count it</Button>
          : tx.direction === 'debit' && tx.source === 'statement' && <Button className="w-full" onClick={async () => { await create('transaction_links', { out_tx_id: tx.id, in_tx_id: null, status: 'confirmed', matched_by: 'owner' }); onClose() }}>This went to my own account</Button>}
        <div className="flex gap-2">
          <Button onClick={async () => { await remove('transactions', tx.id); onClose(); showToast({ text: 'Transaction deleted', undo: () => void restore('transactions', tx.id) }) }}>Delete</Button>
          <Button type="submit" kind="primary" className="flex-1">Save</Button>
        </div>
      </form>
    </Sheet>
  )
}
function BudgetSheet({ month, amount, onClose }: { month: string; amount?: number; onClose: () => void }) {
  const [v, set] = useState(amount ? fromPaise(amount).replace(/\.00$/, '') : '')
  const paise = toPaise(v)
  return (
    <Sheet title={`Budget from ${fmtMonth(month)}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => { e.preventDefault(); if (paise && paise > 0) { await setBudget(month, paise); onClose() } }}>
        <Field label="Monthly budget (₹)"><input className={inputClass} inputMode="decimal" required value={v} onChange={e => set(e.target.value)} placeholder="60000" /></Field>
        <Button type="submit" kind="primary" className="w-full" disabled={!paise || paise < 0}>Save</Button>
      </form>
    </Sheet>
  )
}
