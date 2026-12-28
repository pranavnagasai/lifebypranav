'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { db } from '../data/db'
import { addCategory, addManual, remove } from '../data/repo'
import { categoryFor, namesOf, type Kind } from '../domain/categories'
import { addDays, fmtDay } from '../domain/dates'
import { inr, toPaise } from '../domain/money'
import { Button, cx, Field, inputClass, Segmented, Sheet, showToast } from '../ui/kit'
import { useCategories } from './Groups'

type PaidBy = 'bank' | 'atm' | 'cash'

/** A statement row for the same amount within three days: typing it in again would count it twice. */
async function inStatement(amount: number, date: string, direction: 'debit' | 'credit') {
  return db.transactions.where('tx_date').between(addDays(date, -3), addDays(date, 3), true, true)
    .filter(t => !t.deleted_at && t.source === 'statement' && t.direction === direction && t.amount === amount).first()
}

async function save(v: { amount: number; name: string; category: string; note: string; date: string; paidBy: PaidBy }, kind: Kind) {
  const out = kind === 'expense'
  const id = await addManual({
    tx_date: v.date, amount: v.amount, merchant: v.name, category: v.category, user_note: v.note || null,
    direction: out ? 'debit' : 'credit', flow: !out ? 'income' : v.paidBy === 'atm' ? 'cash_detail' : 'expense',
    awaiting_statement: out && v.paidBy === 'bank',
  })
  showToast({ text: `${out ? 'Expense' : 'Earning'} added to ${v.category}`, undo: () => void remove('transactions', id) })
}

export function AddSheet({ kind, today, start, onClose }: { kind: Kind; today: string; start?: { amount: string; name: string }; onClose: () => void }) {
  const out = kind === 'expense'
  const categories = useCategories()
  const [f, set] = useState({ amount: start?.amount ?? '', name: start?.name ?? '', picked: '', note: '', date: today, paidBy: (out ? 'bank' : 'cash') as PaidBy })
  const [error, setError] = useState('')
  const [group, setGroup] = useState<string | null>(null)
  const newGroup = async () => {
    const name = group!.trim(), existing = namesOf(categories, kind).find(c => c.name.toLowerCase() === name.toLowerCase())
    if (name && !existing) await addCategory(kind, name)
    if (name) set(o => ({ ...o, picked: existing?.name ?? name }))
    setGroup(null)
  }
  const amount = toPaise(f.amount)
  const category = f.picked || categoryFor(f.name, categories, kind)
  const dup = useLiveQuery(() => (amount && amount > 0 && (!out || f.paidBy === 'bank') ? inStatement(amount, f.date, out ? 'debit' : 'credit') : undefined), [amount, f.date, f.paidBy])
  const when = f.date === today ? 'today' : f.date === addDays(today, -1) ? 'yesterday' : fmtDay(f.date)
  // Says exactly what will be saved, including whatever was left to its default.
  const summary = amount && amount > 0 ? `${inr(amount)} · ${category} · ${when}` : out ? 'expense' : 'earning'
  const chip = (on: boolean) => cx('min-h-11 rounded-full border px-4 text-sm', on ? 'border-ink bg-ink font-semibold text-inv' : 'border-line')
  return (
    <Sheet title={out ? 'Add expense' : 'Add earning'} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        if (!amount || amount < 0) return setError('Enter an amount such as 250 or 99.50.')
        await save({ ...f, amount, name: f.name.trim() || category, category, note: f.note.trim() }, kind)
        onClose()
      }}>
        <label className="flex items-baseline justify-center gap-1 border-b border-line pb-2 focus-within:border-ink">
          <span aria-hidden className="num text-2xl text-dim">₹</span>
          <input autoFocus aria-label="Amount in rupees" inputMode="decimal" size={Math.max(4, f.amount.length)} className="num min-w-0 bg-transparent text-center text-4xl font-bold outline-none! focus-visible:outline-none!" placeholder="0" value={f.amount} onChange={e => { set({ ...f, amount: e.target.value }); setError('') }} />
        </label>
        {error && <p role="alert" className="text-sm">! {error}</p>}
        <Field label={out ? 'What for' : 'From'}><input className={inputClass} maxLength={120} value={f.name} onChange={e => set({ ...f, name: e.target.value })} placeholder={`Optional. Empty saves it as “${category}”`} /></Field>
        <div role="group" aria-label="Group" className="flex flex-wrap gap-2">
          {namesOf(categories, kind).map(c => <button key={c.id} type="button" aria-pressed={category === c.name} className={chip(category === c.name)} onClick={() => set({ ...f, picked: c.name })}>{c.name}</button>)}
          {group === null && <button type="button" className={cx(chip(false), 'border-dashed')} onClick={() => setGroup('')}>+ New</button>}
        </div>
        {group !== null && (
          <div className="flex gap-2">
            <input autoFocus aria-label="New group name" className={inputClass} maxLength={40} value={group} onChange={e => setGroup(e.target.value)} placeholder="New group"
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void newGroup() } }} />
            <Button className="shrink-0" onClick={() => void newGroup()}>Add group</Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={f.date === today} className={chip(f.date === today)} onClick={() => set({ ...f, date: today })}>Today</button>
          <button type="button" aria-pressed={f.date === addDays(today, -1)} className={chip(f.date === addDays(today, -1))} onClick={() => set({ ...f, date: addDays(today, -1) })}>Yesterday</button>
          <span className="min-w-40 flex-1"><input type="date" required aria-label="Date" className={inputClass} value={f.date} onChange={e => set({ ...f, date: e.target.value })} /></span>
        </div>
        {out && (
          <div className="space-y-1">
            <Segmented value={f.paidBy} onChange={paidBy => set({ ...f, paidBy })} options={[['bank', 'UPI or card'], ['atm', 'ATM cash'], ['cash', 'Other cash']]} />
            <p className="text-xs text-dim">{f.paidBy === 'bank' ? 'Counted now. When your statement has it, the two become one.' : f.paidBy === 'atm' ? 'Kept as a detail only: the withdrawal already counted.' : 'Cash that did not come from an ATM. Counted as spending.'}</p>
          </div>
        )}
        {!out && <p className="text-xs text-dim">For money received in cash. Bank credits come from your statement.</p>}
        <Field label={out ? 'Why did I spend this? (optional)' : 'What was this for? (optional)'}><input className={inputClass} maxLength={500} value={f.note} onChange={e => set({ ...f, note: e.target.value })} /></Field>
        {dup && <p role="alert" className="text-sm">! Your statement already has {inr(dup.amount)} on {fmtDay(dup.tx_date)} ({dup.merchant}). Adding this would count it twice.</p>}
        <Button type="submit" kind="primary" className="w-full">{dup ? `Add anyway · ${summary}` : `Add ${summary}`}</Button>
      </form>
    </Sheet>
  )
}

/** Amount, what for, Add: saved as a UPI or card payment, grouped by its name. */
export function QuickAdd({ today, onCheck }: { today: string; onCheck: (start: { amount: string; name: string }) => void }) {
  const categories = useCategories()
  const [f, set] = useState({ amount: '', name: '' })
  const amount = toPaise(f.amount)
  const group = categoryFor(f.name, categories, 'expense')
  return (
    <div>
    <form className="flex gap-2" onSubmit={async e => {
      e.preventDefault()
      if (!amount || amount < 0) return
      // Looks like something already uploaded: show the full form, which says so.
      if (await inStatement(amount, today, 'debit')) return onCheck(f)
      set({ amount: '', name: '' })
      await save({ amount, name: f.name.trim() || group, category: group, note: '', date: today, paidBy: 'bank' }, 'expense')
    }}>
      <span className="w-20 shrink-0"><input aria-label="Quick amount" inputMode="decimal" className={inputClass} placeholder="₹0" value={f.amount} onChange={e => set({ ...f, amount: e.target.value })} /></span>
      <span className="min-w-0 flex-1"><input aria-label="Quick what for" enterKeyHint="done" maxLength={120} className={inputClass} placeholder="What for" value={f.name} onChange={e => set({ ...f, name: e.target.value })} /></span>
      <Button type="submit" className="shrink-0" disabled={!amount || amount < 0}>Add</Button>
    </form>
    {!!amount && amount > 0 && <p aria-live="polite" className="px-1 pt-1.5 text-xs text-dim">Saves as {inr(amount)} · {f.name.trim() || group} · group {group} · today · UPI or card</p>}
    </div>
  )
}
