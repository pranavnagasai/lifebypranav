'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { api, ApiError } from '../data/api'
import { db } from '../data/db'
import { syncNow } from '../data/sync'
import { fmtDay } from '../domain/dates'
import { inr, toPaise } from '../domain/money'
import { kindOf } from '../domain/categories'
import { Button, Check, cx, Field, inputClass, Sheet } from '../ui/kit'
import { CategorySelect } from './Groups'

type Row = { seq: number; date: string; merchant: string; category: string; narration: string; direction: 'debit' | 'credit'; amount: string; typed?: { name: string; category: string; note?: string | null } }
type Edit = { merchant: string; category: string; note: string }
type Preview = { importId: string; bank: string; last4: string; from: string; to: string; alreadyImportedOn: string | null; total: number; duplicates: number; tooOld: number; new: Row[]; uncertain: Row[]; deleted: (Row & { id: string })[] }
type Result = { matched: number; added: number; deleted: number; restored: number; duplicates: number; transfersLinked: number; transfersToConfirm: number }

export default function ImportSheet({ onClose, onDone }: { onClose: () => void; onDone: (date: string) => void }) {
  const signedIn = useLiveQuery(async () => Boolean(await db.meta.get('account')))
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [askPassword, setAskPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [p, setP] = useState<Preview | null>(null)
  const [include, setInclude] = useState<Set<number>>(new Set())
  const [result, setResult] = useState<Result | null>(null)
  const [edits, setEdits] = useState<Record<number, Edit>>({})
  const [leaving, setLeaving] = useState(false)
  const [exclude, setExclude] = useState<Set<number>>(new Set())
  const [back, setBack] = useState<Set<string>>(new Set())
  const [separate, setSeparate] = useState<Set<number>>(new Set())

  const run = async (job: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await job()
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'needs_password' || e.code === 'wrong_password')) setAskPassword(true)
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Nothing was imported.')
    } finally {
      setBusy(false)
    }
  }
  const upload = (f: File, pw?: string) => run(async () => {
    if (f.size > 10 * 1024 * 1024) throw new ApiError(413, 'too_large', 'This file is over 10 MB.')
    const body = new FormData()
    body.append('file', f)
    if (pw) body.append('password', pw)
    setP(await api<Preview>('/statements/preview', body))
    setPassword('')
  })
  const pick = (f?: File | null) => {
    if (!f) return
    setFile(f)
    setAskPassword(false)
    setPassword('')
    void upload(f)
  }
  if (signedIn === false) return <Sheet title="Upload statement" onClose={onClose}><p className="text-sm text-dim">Sign in first. Statements are read by your own server.</p></Sheet>
  if (result && p) return (
    <Sheet title="Import finished" onClose={() => onDone(p.to)}>
      <ul className="space-y-1 text-sm"><li>{result.added} added</li>{result.deleted > 0 && <li>{result.deleted} deleted, and remembered for next time</li>}{result.restored > 0 && <li>{result.restored} added back</li>}{result.matched > 0 && <li>{result.matched} matched with what you typed, counted once</li>}<li>{result.duplicates - result.restored} already there, not added again</li>
        {result.transfersLinked > 0 && <li>{result.transfersLinked} own transfers linked</li>}
        {result.transfersToConfirm > 0 && <li>{result.transfersToConfirm} possible own transfers for you to confirm</li>}</ul>
      <Button kind="primary" className="w-full" onClick={() => onDone(p.to)}>Show transactions</Button>
    </Sheet>
  )
  if (p) {
    const flip = <T,>(s: Set<T>, k: T) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n }
    const count = p.new.length + include.size - exclude.size + back.size, changes = count + exclude.size
    const close = () => (Object.keys(edits).length + exclude.size + back.size > 0 && !leaving ? setLeaving(true) : onClose())
    const rowProps = (r: Row) => ({ r, edit: edits[r.seq], onEdit: (e: Edit) => setEdits(old => ({ ...old, [r.seq]: e })), gone: exclude.has(r.seq), separate: separate.has(r.seq), onSeparate: () => setSeparate(flip(separate, r.seq)), onDelete: () => setExclude(flip(exclude, r.seq)) })
    const sections = [['Expenses', p.new.filter(r => r.direction === 'debit')], ['Earnings', p.new.filter(r => r.direction === 'credit')]] as const
    return (
      <Sheet wide title={`${p.bank === 'AXIS' ? 'Axis' : p.bank} ••${p.last4}`} onClose={close}>
        <p className="text-sm text-dim">{fmtDay(p.from)} to {fmtDay(p.to)} · <b className="text-ink">{p.new.length} new</b>, {p.duplicates} already imported{p.tooOld > 0 && `, ${p.tooOld} older than a year left out`}</p>
        {p.alreadyImportedOn && <p className="text-sm">This file was already imported on {fmtDay(p.alreadyImportedOn)}.</p>}
        {p.new.length + p.uncertain.length > 0 && <p className="text-xs text-dim">Change any name, reason or group now, or later. A name and group you change are remembered for the next statement.</p>}
        {p.uncertain.length > 0 && <section><h3 className="text-sm font-semibold">Possible duplicates</h3><p className="text-xs text-dim">Same day and amount as something you already have. Tick only real extra payments.</p>
          {p.uncertain.map(r => <div key={r.seq} className="flex items-start"><Check label={`Add ${r.merchant}`} checked={include.has(r.seq)} onChange={() => setInclude(flip(include, r.seq))} /><ImportRow {...rowProps(r)} onDelete={undefined} /></div>)}</section>}
        {sections.map(([title, rows]) => rows.length > 0 && (
          <section key={title}>
            <h3 className="flex justify-between border-b border-line pb-2 text-sm font-semibold"><span>{title} ({rows.length})</span><span className="num">{inr(rows.filter(r => !exclude.has(r.seq)).reduce((n, r) => n + (toPaise(r.amount) ?? 0), 0))}</span></h3>
            <div className="divide-y divide-line">{rows.map(r => <ImportRow key={r.seq} {...rowProps(r)} />)}</div>
          </section>
        ))}
        {p.deleted.length > 0 && (
          <section>
            <h3 className="border-b border-line pb-2 text-sm font-semibold">You deleted these before ({p.deleted.length})</h3>
            <div className="divide-y divide-line">{p.deleted.map(r => <Crossed key={r.id} r={r} name={r.merchant} back={back.has(r.id)} onFlip={() => setBack(flip(back, r.id))} />)}</div>
          </section>
        )}
        <div className="sticky bottom-0 -mx-4 -mb-4 space-y-2 border-t border-line bg-card p-4">
          {error && <p role="alert" className="text-sm">! {error}</p>}
          {leaving ? (
            <><p className="text-sm">Leave without adding? Your edits here will be lost.</p>
              <div className="flex gap-2"><Button className="flex-1" onClick={onClose}>Leave</Button><Button kind="primary" className="flex-1" onClick={() => setLeaving(false)}>Keep editing</Button></div></>
          ) : (
            <div className="flex gap-2"><Button onClick={close}>{changes || p.uncertain.length ? 'Cancel' : 'Close'}</Button>
              {(changes > 0 || p.uncertain.length > 0) && <Button kind="primary" className="flex-1" disabled={busy || !changes} onClick={() => run(async () => {
                // An emptied name falls back to the one read from the statement.
                const all = new Map([...p.new, ...p.uncertain].map(r => [r.seq, r]))
                const clean = Object.fromEntries(Object.entries(edits).map(([k, e]) => [k, { ...e, merchant: e.merchant.trim() || all.get(Number(k))!.merchant }]))
                setResult(await api<Result>(`/statements/${p.importId}/commit`, { include: [...include], exclude: [...exclude], restore: [...back], separate: [...separate], edits: clean }))
                await syncNow()
              })}>{busy ? 'Saving…' : count ? `Add ${count}` : 'Save'}</Button>}</div>
          )}
        </div>
      </Sheet>
    )
  }
  return (
    <Sheet title="Upload statement" onClose={onClose}>
      <label onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); pick(e.dataTransfer.files[0]) }}
        className="flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-dim/50 px-4 text-center text-sm focus-within:border-ink">
        {busy ? 'Reading… (the server may be waking up)' : (file?.name ?? 'Choose or drop an SBI or Axis Excel statement')}
        <span className="mt-1 text-xs text-dim">.xls, .xlsx or .csv, up to 10 MB</span>
        <input type="file" className="sr-only" disabled={busy} accept=".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
      </label>
      {askPassword && file && (
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); void upload(file, password) }}>
          <Field label="Statement password (used once, never saved)"><input type="password" autoComplete="off" required className={inputClass} value={password} onChange={e => setPassword(e.target.value)} /></Field>
          <Button type="submit" kind="primary" className="w-full" disabled={busy}>Open statement</Button>
        </form>
      )}
      {error && <p role="alert" className="text-sm">! {error}</p>}
    </Sheet>
  )
}
/** Every field is editable in place, so a whole statement can be named in one pass. */
function ImportRow({ r, edit, onEdit, gone, onDelete, separate, onSeparate }: { r: Row; edit?: Edit; onEdit: (e: Edit) => void; gone?: boolean; onDelete?: () => void; separate?: boolean; onSeparate?: () => void }) {
  const mine = separate ? undefined : r.typed
  const v = edit ?? (mine ? { merchant: mine.name, category: mine.category, note: mine.note ?? '' } : { merchant: r.merchant, category: r.category, note: '' })
  if (gone && onDelete) return <Crossed r={r} name={v.merchant || r.merchant} back={false} onFlip={onDelete} />
  return (
    <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 py-3 md:grid-cols-[1fr_1fr_10rem]">
      <div className="col-span-full flex items-baseline justify-between gap-3 text-xs text-dim">
        <span className="num shrink-0">{fmtDay(r.date)}</span><span className="min-w-0 flex-1 truncate" title={r.narration}>{r.narration}</span><span className="num shrink-0 text-sm font-semibold text-ink">{inr(toPaise(r.amount) ?? 0)}</span>
        {onDelete && <button type="button" aria-label={`Delete ${r.merchant}`} onClick={onDelete} className="-my-3 -mr-3 size-11 shrink-0 text-base text-dim">✕</button>}
      </div>
      <input aria-label={`Name, ${r.merchant}`} className={cx(inputClass, 'col-span-full md:col-span-1')} maxLength={120} value={v.merchant} onChange={e => onEdit({ ...v, merchant: e.target.value })} placeholder={r.merchant} />
      <input aria-label={`${r.direction === 'debit' ? 'Why' : 'What for'}, ${r.merchant}`} className={inputClass} maxLength={500} value={v.note} onChange={e => onEdit({ ...v, note: e.target.value })} placeholder={r.direction === 'debit' ? 'Why?' : 'What for?'} />
      <CategorySelect label={`Group, ${r.merchant}`} kind={kindOf(r.direction)} value={v.category} onChange={category => onEdit({ ...v, category })} />
      {r.typed && onSeparate && (
        <p className="col-span-full flex items-center justify-between gap-2 text-xs text-dim">
          <span>{separate ? 'Kept as two separate payments.' : `You already typed this in as “${r.typed.name}”. It will be counted once.`}</span>
          <Button kind="ghost" className="shrink-0 px-2 underline" onClick={onSeparate}>{separate ? 'Same payment' : 'Not the same'}</Button>
        </p>
      )}
    </div>
  )
}
/** A deleted row stays visible, crossed out, so it can be added back. */
function Crossed({ r, name, back, onFlip }: { r: Row; name: string; back: boolean; onFlip: () => void }) {
  return (
    <div className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-1 text-sm">
      <span className="num w-14 shrink-0 text-xs text-dim">{fmtDay(r.date)}</span>
      <span className={cx('min-w-0 flex-1 truncate', !back && 'text-dim line-through')}>{name}</span>
      <span className={cx('num', !back && 'text-dim line-through')}>{inr(toPaise(r.amount) ?? 0)}</span>
      <Button className="shrink-0 px-3" onClick={onFlip}>{back ? 'Delete' : 'Add back'}</Button>
    </div>
  )
}
