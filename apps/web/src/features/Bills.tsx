'use client'
import { useState } from 'react'
import { type Bill, type Tx } from '../data/db'
import { create, remove, restore, setMark, update } from '../data/repo'
import { FALLBACK, type Kind } from '../domain/categories'
import { addDays, fmtDay, parseIso } from '../domain/dates'
import type { Due } from '../domain/bills'
import { fromPaise, inr, toPaise } from '../domain/money'
import { Button, Check, cx, Field, inputClass, Segmented, Sheet, showToast } from '../ui/kit'
import { CategorySelect } from './Groups'

export type BillDraft = { kind: Bill['kind']; name: string; amount: number; category: string; cadence: Bill['cadence']; due_date: string }
export const newBill = (kind: Bill['kind'], today: string): BillDraft => ({ kind, name: '', amount: 0, category: kind === 'bill' ? 'Bills' : 'Salary', cadence: 'monthly', due_date: today })

const daysTo = (date: string, today: string) => Math.round((parseIso(date).getTime() - parseIso(today).getTime()) / 86_400_000)
export function when(d: Due, today: string) {
  const income = d.bill.kind === 'income'
  if (d.state === 'paid') {
    if (d.tx) return `${income ? 'Received' : 'Paid'} ${fmtDay(d.tx.tx_date)} · in your ${d.tx.source === 'statement' ? 'statement' : 'entries'}`
    return d.mark?.atm_cash ? 'Paid with ATM cash' : `${income ? 'Received' : 'Paid'} · not in a statement yet`
  }
  const n = daysTo(d.date, today)
  return `${fmtDay(d.date)} · ${n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : `${-n} day${n === -1 ? '' : 's'} ${income ? 'late' : 'overdue'}`}`
}

function mark(d: Due, paid: boolean) {
  const before = d.mark
  void setMark(d.bill.id, d.date, paid)
  if (paid) showToast({ text: `${d.bill.name} marked ${d.bill.kind === 'bill' ? 'paid' : 'received'}`, undo: () => void setMark(d.bill.id, d.date, before?.paid ?? false, { atm_cash: before?.atm_cash, tx_id: before?.tx_id }) })
}

export function DueRow({ d, today, onOpen }: { d: Due; today: string; onOpen: () => void }) {
  const paid = d.state === 'paid'
  return (
    <li className="flex items-center gap-1 border-t border-line px-4 py-1 first:border-t-0">
      <Check checked={paid} onChange={v => mark(d, v)} label={`${d.bill.name} due ${fmtDay(d.date)} ${d.bill.kind === 'bill' ? 'paid' : 'received'}`} />
      <button type="button" onClick={onOpen} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left">
        <span className="min-w-0 flex-1"><span className={cx('block truncate text-sm', paid && 'text-dim')}>{d.bill.name}</span>
          <span className={cx('block text-xs', d.state === 'overdue' ? 'font-semibold text-ink' : 'text-dim')}>{d.state === 'overdue' && '! '}{when(d, today)}</span></span>
        <span className={cx('num text-sm', paid && 'text-dim')}>{d.bill.kind === 'income' && '+ '}{inr(d.tx?.amount ?? d.bill.amount)}</span>
      </button>
    </li>
  )
}

/** The next thing due, with a one-tap button. */
export function NextDue({ d, today, onOpen }: { d: Due; today: string; onOpen: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-dim/50 p-2">
      <span className="num grid size-11 shrink-0 place-items-center rounded-lg border border-line text-center text-xs leading-tight">{fmtDay(d.date)}</span>
      <button type="button" onClick={onOpen} className="min-h-11 min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-semibold">{d.bill.name}</span>
        <span className="block truncate text-xs text-dim">{when(d, today)}</span>
      </button>
      <span className="num text-sm">{inr(d.bill.amount)}</span>
      <Button kind="primary" className="px-3" onClick={() => mark(d, true)}>{d.bill.kind === 'bill' ? 'Paid' : 'Got it'}</Button>
    </div>
  )
}

/** Add or edit a bill or an expected income, and deal with one of its due dates. */
export function BillSheet({ draft, bill, due, today, txs, onClose }: { draft: BillDraft; bill?: Bill; due?: Due; today: string; txs: Tx[]; onClose: () => void }) {
  const [f, set] = useState({ name: draft.name, amount: draft.amount ? fromPaise(draft.amount).replace(/\.00$/, '') : '', category: draft.category, cadence: draft.cadence, due_date: draft.due_date })
  const [error, setError] = useState('')
  const income = draft.kind === 'income', kind: Kind = income ? 'income' : 'expense'
  const paid = due?.state === 'paid'
  const group = f.category || FALLBACK[kind]
  const every = { once: 'One-time', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }[f.cadence]
  const fallbackName = group === FALLBACK[kind] ? `${every} ${income ? 'income' : 'bill'}` : group
  // Payments near the due date, to point at when the automatic match misses one.
  const choices = due && !due.tx ? txs.filter(t => !t.deleted_at && t.direction === (income ? 'credit' : 'debit') && t.tx_date >= addDays(due.date, -35) && t.tx_date <= addDays(due.date, 35))
    .sort((a, b) => Math.abs(a.amount - due.bill.amount) - Math.abs(b.amount - due.bill.amount)).slice(0, 30) : []
  return (
    <Sheet title={bill ? bill.name : income ? 'Expected income' : 'New bill'} onClose={onClose}>
      {bill && due && (
        <div className="space-y-2 rounded-lg border border-line p-3">
          <p className="text-sm">{due.date > today ? 'Due' : 'Was due'} {fmtDay(due.date)} · {when(due, today)}</p>
          {due.tx && <p className="truncate text-xs text-dim">{due.tx.merchant} · {inr(due.tx.amount)}</p>}
          <div className="flex gap-2">
            <Button kind={paid ? 'plain' : 'primary'} className="flex-1" onClick={() => { mark(due, !paid); onClose() }}>{paid ? `Not ${income ? 'received' : 'paid'}` : `Mark ${income ? 'received' : 'paid'}`}</Button>
            {!paid && !income && <Button className="flex-1" onClick={async () => { await setMark(bill.id, due.date, true, { atm_cash: true }); onClose() }}>Paid with ATM cash</Button>}
          </div>
          {choices.length > 0 && (
            <select aria-label="Pick the payment from your statement" className={inputClass} value="" onChange={async e => { await setMark(bill.id, due.date, true, { tx_id: e.target.value }); onClose() }}>
              <option value="" disabled>{paid ? 'Pick its payment…' : 'Or pick the payment…'}</option>
              {choices.map(t => <option key={t.id} value={t.id}>{fmtDay(t.tx_date)} · {inr(t.amount)} · {t.merchant}</option>)}
            </select>
          )}
        </div>
      )}
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        const amount = toPaise(f.amount)
        if (!amount || amount < 0) return setError('Enter an amount such as 250 or 99.50.')
        const v = { kind: draft.kind, name: f.name.trim() || fallbackName, amount, category: group, cadence: f.cadence, due_date: f.due_date }
        await (bill ? update('bills', bill.id, v) : create('bills', v))
        onClose()
      }}>
        <Field label={income ? 'From' : 'Name'}><input className={inputClass} maxLength={120} value={f.name} onChange={e => set({ ...f, name: e.target.value })} placeholder={`Optional. Empty saves it as “${fallbackName}”`} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Amount (₹)"><input className={inputClass} required inputMode="decimal" value={f.amount} onChange={e => { set({ ...f, amount: e.target.value }); setError('') }} /></Field>
          <Field label={f.cadence === 'once' ? 'Due date' : 'First due date'}><input type="date" required className={inputClass} value={f.due_date} onChange={e => set({ ...f, due_date: e.target.value })} /></Field>
        </div>
        {error && <p role="alert" className="text-sm">! {error}</p>}
        <Segmented value={f.cadence} onChange={cadence => set({ ...f, cadence })} options={[['once', 'Once'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']]} />
        <Field label="Group"><CategorySelect kind={kind} value={f.category} onChange={category => set({ ...f, category })} /></Field>
        <div className="flex gap-2">
          {bill && <Button onClick={async () => { await remove('bills', bill.id); onClose(); showToast({ text: `${bill.name} deleted`, undo: () => void restore('bills', bill.id) }) }}>Delete</Button>}
          <Button type="submit" kind="primary" className="flex-1">Save</Button>
        </div>
      </form>
    </Sheet>
  )
}
