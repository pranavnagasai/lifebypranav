'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { db, type Category } from '../data/db'
import { addCategory, deleteCategory, saveCategory } from '../data/repo'
import { FALLBACK, nameProblem, namesOf, type Kind } from '../domain/categories'
import { Button, cx, Field, inputClass, Segmented, Sheet, showToast } from '../ui/kit'

export const useCategories = () => useLiveQuery(() => db.categories.toArray()) ?? []

/** Pick a group, or type a new one without leaving the form. */
export function CategorySelect({ kind, value, onChange, className, label }: { kind: Kind; value: string; onChange: (v: string) => void; className?: string; label?: string }) {
  const all = useCategories()
  const [adding, setAdding] = useState<string | null>(null)
  const names = namesOf(all, kind).map(c => c.name)
  if (adding !== null) {
    const add = async () => {
      const name = adding.trim()
      if (!name) return setAdding(null)
      const existing = names.find(n => n.toLowerCase() === name.toLowerCase())
      if (!existing) await addCategory(kind, name)
      onChange(existing ?? name)
      setAdding(null)
    }
    return (
      <span className={cx('flex gap-1', className)}>
        <input autoFocus aria-label="New group name" className={inputClass} maxLength={40} value={adding} onChange={e => setAdding(e.target.value)} placeholder="New group"
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void add() } }} />
        <Button className="px-3" onClick={() => void add()}>Add</Button>
      </span>
    )
  }
  return (
    <select aria-label={label} className={cx(inputClass, className)} value={value} onChange={e => (e.target.value === '\n' ? setAdding('') : onChange(e.target.value))}>
      {[...new Set([...names, value])].map(n => <option key={n}>{n}</option>)}
      <option value={'\n'}>+ New group…</option>
    </select>
  )
}

export function GroupsSheet({ initial, onClose }: { initial: Kind; onClose: () => void }) {
  const all = useCategories()
  const [kind, setKind] = useState(initial)
  const [edit, setEdit] = useState<Category | 'new' | null>(null)
  if (edit) return <GroupForm key={edit === 'new' ? 'new' : edit.id} all={all} kind={kind} item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />
  return (
    <Sheet title="Groups" onClose={onClose}>
      <Segmented value={kind} onChange={setKind} options={[['expense', 'Expenses'], ['income', 'Earnings']]} />
      <ul className="divide-y divide-line">
        {namesOf(all, kind).map(c => (
          <li key={c.id}><button type="button" disabled={c.name === FALLBACK[kind]} onClick={() => setEdit(c)} className="flex min-h-12 w-full items-center gap-3 text-left text-sm">
            <span className="shrink-0">{c.name}</span>
            <span className="min-w-0 flex-1 truncate text-right text-xs text-dim">{c.name === FALLBACK[kind] ? 'Everything that fits nowhere else' : c.keywords || 'No sorting words'}</span>
            {c.name !== FALLBACK[kind] && <span aria-hidden className="text-dim">›</span>}
          </button></li>
        ))}
      </ul>
      <Button kind="primary" className="w-full" onClick={() => setEdit('new')}>+ Add group</Button>
    </Sheet>
  )
}
function GroupForm({ all, kind, item, onClose }: { all: Category[]; kind: Kind; item: Category | null; onClose: () => void }) {
  const [name, setName] = useState(item?.name ?? '')
  const [words, setWords] = useState(item?.keywords ?? '')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  return (
    <Sheet title={item ? `Edit ${item.name}` : 'New group'} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        const problem = nameProblem(all, kind, name, item?.id)
        if (problem) return setError(problem)
        const keywords = words.split(',').map(w => w.trim()).filter(Boolean).join(', ')
        await (item ? saveCategory(item, name, keywords) : addCategory(kind, name, keywords))
        onClose()
      }}>
        <Field label="Name"><input className={inputClass} required maxLength={40} value={name} onChange={e => { setName(e.target.value); setError('') }} placeholder={kind === 'expense' ? 'Travel' : 'Freelance'} /></Field>
        {error && <p role="alert" className="text-sm">! {error}</p>}
        <Field label="Words that sort a payment here, separated by commas (optional)">
          <textarea rows={3} maxLength={1000} className={cx(inputClass, 'py-2')} value={words} onChange={e => setWords(e.target.value)} placeholder={kind === 'expense' ? 'makemytrip, indigo, oyo' : 'upwork, client name'} />
        </Field>
        <p className="text-xs text-dim">New words apply to the next statement you upload.{item && ' Renaming also updates transactions already in this group.'}</p>
        {confirm && item ? (
          <div className="space-y-2"><p className="text-sm">Its transactions move to {FALLBACK[kind]}. This cannot be undone.</p>
            <div className="flex gap-2"><Button className="flex-1" onClick={() => setConfirm(false)}>Keep it</Button>
              <Button kind="primary" className="flex-1" onClick={async () => { await deleteCategory(item); onClose(); showToast({ text: `${item.name} deleted` }) }}>Delete group</Button></div></div>
        ) : (
          <div className="flex gap-2">{item && <Button onClick={() => setConfirm(true)}>Delete</Button>}<Button type="submit" kind="primary" className="flex-1">Save</Button></div>
        )}
      </form>
    </Sheet>
  )
}
