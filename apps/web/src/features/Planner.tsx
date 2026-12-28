'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { db, type Note, type PlannerItem } from '../data/db'
import { create, remove, restore, setItemDone, setItemSaved, update } from '../data/repo'
import { layoutDay } from '../domain/calendarLayout'
import { addDays, addMonths, fmtDay, fmtDuration, fmtFull, fmtMonth, fmtTime, fmtWeekday, iso, monthGrid, weekDays } from '../domain/dates'
import { parseQuickAdd, splitDump, type Parsed } from '../domain/quickAdd'
import { useAddAction } from '../shell/addAction'
import { BookmarkIcon } from '../shell/icons'
import { Button, Card, CardTitle, Check, cx, Field, inputClass, Page, Segmented, Sheet, showToast, useNow } from '../ui/kit'

type Draft = Omit<PlannerItem, 'id'>
const toDraft = (p: Parsed): Draft => ({ title: p.title, description: null, scheduled_date: p.date ?? null, scheduled_time: p.time ?? null, duration_min: p.durationMin ?? null, is_done: false })
const describe = (p: { scheduled_date?: string | null; scheduled_time?: string | null; duration_min?: number | null }) =>
  [p.scheduled_date ? fmtFull(p.scheduled_date) : 'No date', p.scheduled_date && (p.scheduled_time ? fmtTime(p.scheduled_time) : 'anytime'), p.scheduled_time && fmtDuration(p.duration_min ?? 60)].filter(Boolean).join(' · ')
const toggle = (i: PlannerItem) => void setItemDone(i.id, !i.is_done)

type View = 'day' | 'week' | 'month'
export default function Planner({ active, tab }: { active: boolean; tab: 'list' | 'calendar' | 'notes' }) {
  const [sheet, setSheet] = useState<{ item?: PlannerItem; draft: Draft } | null>(null)
  const now = useNow()
  const [day, setDay] = useState(now.date)
  const [view, setView] = useState<View>(() => (matchMedia('(max-width: 767px)').matches ? 'day' : 'week'))
  const step = (n: number) => setDay(view === 'month' ? addMonths(day, n) : addDays(day, view === 'week' ? 7 * n : n))
  // Tapping the date range, or Today when already there, switches between the week and the month.
  const flip = () => setView(view === 'month' ? 'week' : 'month')
  const today = useLiveQuery(async () => (await db.planner_items.where('scheduled_date').equals(now.date).toArray()).filter(i => !i.deleted_at), [now.date])
  const open = (item: PlannerItem) => setSheet({ item, draft: item })
  const week = weekDays(day)
  const title = tab === 'notes' ? undefined : tab === 'list' ? "Today's plan" : (
    <button type="button" onClick={flip} aria-label="Switch between week and month" className="min-h-11 whitespace-nowrap text-left text-base md:text-xl">
      {view === 'month' ? fmtMonth(day) : view === 'week' ? `${fmtDay(week[0]!)} – ${fmtDay(week[6]!)}` : fmtFull(day)} <span aria-hidden className="text-sm text-dim">▾</span>
    </button>
  )
  const newItem = () => setSheet({ draft: { ...toDraft({ title: '' }), scheduled_date: tab === 'calendar' ? day : now.date } })
  useAddAction(active && tab !== 'notes', 'Add to plan', newItem)
  const rightSide = <>
      {tab === 'list' && today && today.length > 0 && <span className="num text-xs">{today.filter(i => i.is_done).length} of {today.length} done</span>}
      {tab === 'calendar' && <>
        <Button aria-label={`Previous ${view}`} className="px-3" onClick={() => step(-1)}>‹</Button>
        <Button className="px-3" onClick={() => (day === now.date ? flip() : setDay(now.date))}>Today</Button>
        <Button aria-label={`Next ${view}`} className="px-3" onClick={() => step(1)}>›</Button>
      </>}
    </>
  return (
    <Page title={title} right={tab === 'notes' ? undefined : rightSide}>
      {tab === 'calendar' && <div className="mb-3 md:ml-auto md:w-72"><Segmented value={view} onChange={setView} options={[['day', 'Day'], ['week', 'Week'], ['month', 'Month']]} /></div>}
      {tab !== 'notes' && (
        <div className={cx('mb-3', tab === 'calendar' && 'max-md:fixed max-md:inset-x-3 max-md:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] max-md:z-10 max-md:mb-0 max-md:rounded-2xl max-md:border max-md:border-line max-md:bg-page max-md:p-2')}>
          <QuickAdd onReview={draft => setSheet({ draft })} />
        </div>
      )}
      {tab === 'list' && <ListView today={now.date} items={today ?? []} onEdit={open} />}
      {tab === 'calendar' && <Calendar view={view} day={day} now={now} setDay={setDay} openDay={d => { setDay(d); setView('day') }} onOpen={open} active={active} />}
      {tab === 'notes' && <Notes active={active} />}
      {sheet && <ItemSheet {...sheet} onClose={() => setSheet(null)} />}
    </Page>
  )
}

function QuickAdd({ onReview }: { onReview: (d: Draft) => void }) {
  const [text, setText] = useState('')
  const parsed = text.trim() ? parseQuickAdd(text) : null
  return (
    <form onSubmit={async e => {
      e.preventDefault()
      if (!parsed) return
      const draft = toDraft(parsed)
      setText('')
      // Phone: check before saving. Desktop: save at once, with Undo.
      if (matchMedia('(max-width: 767px)').matches) return onReview(draft)
      const id = await create('planner_items', draft)
      showToast({ text: `Added: ${draft.title} · ${describe(draft)}`, undo: () => void remove('planner_items', id) })
    }}>
      <input className={inputClass} aria-label="Quick add" enterKeyHint="done" maxLength={300} value={text} onChange={e => setText(e.target.value)} placeholder="Gym tomorrow 7am for 45 min" />
      {parsed && <p aria-live="polite" className="px-1 pt-1.5 text-xs text-dim">{parsed.title} · {describe(toDraft(parsed))}</p>}
    </form>
  )
}

function ItemSheet({ item, draft, onClose }: { item?: PlannerItem; draft: Draft; onClose: () => void }) {
  const [f, set] = useState({ title: draft.title, date: draft.scheduled_date ?? '', time: draft.scheduled_time ?? '', min: String(draft.duration_min ?? 60), description: draft.description ?? '' })
  const fallbackTitle = f.date && f.time ? `To-do at ${fmtTime(f.time)}` : 'To-do'
  return (
    <Sheet title={item ? 'Edit item' : 'New item'} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        const time = f.date && f.time ? f.time : null
        const v: Draft = { title: f.title.trim() || fallbackTitle, description: f.description.trim() || null, scheduled_date: f.date || null, scheduled_time: time, duration_min: time ? Number(f.min) || 60 : null, is_done: draft.is_done }
        await (item ? update('planner_items', item.id, v) : create('planner_items', v))
        onClose()
      }}>
        <Field label="Title"><input className={inputClass} autoFocus={!item} maxLength={300} value={f.title} onChange={e => set({ ...f, title: e.target.value })} placeholder={`Optional. Empty saves it as “${fallbackTitle}”`} /></Field>
        <Field label="Date"><input type="date" className={inputClass} value={f.date} onChange={e => set({ ...f, date: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Time (blank = anytime)"><input type="time" className={inputClass} disabled={!f.date} value={f.time} onChange={e => set({ ...f, time: e.target.value })} /></Field>
          <Field label="Length (empty = 60 min)"><input type="number" min="5" max="1440" className={inputClass} disabled={!f.time} value={f.min} placeholder="60" onChange={e => set({ ...f, min: e.target.value })} /></Field>
        </div>
        <Field label="Description"><textarea rows={3} className={cx(inputClass, 'py-2')} value={f.description} onChange={e => set({ ...f, description: e.target.value })} /></Field>
        {item && <Button className="w-full" onClick={() => { toggle(item); onClose() }}>{item.is_done ? 'Mark not done' : 'Mark done'}</Button>}
        <div className="flex gap-2">
          {item ? <Button onClick={async () => { await remove('planner_items', item.id); onClose(); showToast({ text: 'Deleted', undo: () => void restore('planner_items', item.id) }) }}>Delete</Button>
            : <Button className="flex-1" onClick={onClose}>Cancel</Button>}
          <Button type="submit" kind="primary" className="flex-1">{item ? 'Save' : 'Add to plan'}</Button>
        </div>
      </form>
    </Sheet>
  )
}

function ListView({ today, items, onEdit }: { today: string; items: PlannerItem[]; onEdit: (i: PlannerItem) => void }) {
  const other = useLiveQuery(async () => {
    const all = (await db.planner_items.toArray()).filter(i => !i.deleted_at && !i.is_done)
    return { undated: all.filter(i => !i.scheduled_date), late: all.filter(i => i.scheduled_date && i.scheduled_date < today).sort((a, b) => b.scheduled_date!.localeCompare(a.scheduled_date!)) }
  }, [today])
  const left = items.filter(i => !i.is_done)
  const sorted = left.sort((a, b) => (a.scheduled_time ?? '99').localeCompare(b.scheduled_time ?? '99'))
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div className="space-y-3">
        <Card>{sorted.length ? <ul className="divide-y divide-line">{sorted.map(i => <ItemRow key={i.id} item={i} onEdit={onEdit} />)}</ul>
          : <p className="p-4 text-sm text-dim">{items.length ? 'Everything planned for today is done.' : 'Nothing planned for today. Type above, for example “Dentist Tue 4pm”.'}</p>}</Card>
        {!!other?.late.length && <Card><CardTitle>Not finished</CardTitle><ul className="divide-y divide-line">{other.late.map(i => <ItemRow key={i.id} item={i} onEdit={onEdit} showDate />)}</ul></Card>}
        {!!other?.undated.length && <Card><CardTitle>No date</CardTitle><ul className="divide-y divide-line">{other.undated.map(i => <ItemRow key={i.id} item={i} onEdit={onEdit} />)}</ul></Card>}
      </div>
      <div className="space-y-3"><Saved onEdit={onEdit} /><History today={today} onEdit={onEdit} /><BrainDump /></div>
    </div>
  )
}
/** Tasks you chose to keep. They are never cleared. */
function Saved({ onEdit }: { onEdit: (i: PlannerItem) => void }) {
  const saved = useLiveQuery(async () => (await db.planner_items.toArray())
    .filter(i => i.saved && !i.deleted_at)
    .sort((a, b) => Number(a.is_done) - Number(b.is_done) || a.title.localeCompare(b.title)))
  if (!saved) return null
  return (
    <Card>
      <CardTitle right={<span className="num text-xs text-dim">{saved.length || ''}</span>}>Saved</CardTitle>
      {saved.length ? <ul className="divide-y divide-line">{saved.map(i => <ItemRow key={i.id} item={i} onEdit={onEdit} />)}</ul>
        : <p className="px-4 pb-3 text-sm text-dim">Tap the bookmark on a task to keep it here. Other finished tasks are erased the next day.</p>}
    </Card>
  )
}
/** Finished items, newest first, under the day they were finished. */
function History({ today, onEdit }: { today: string; onEdit: (i: PlannerItem) => void }) {
  const [days, setDays] = useState(7)
  const done = useLiveQuery(async () => (await db.planner_items.toArray())
    .filter(i => i.is_done && !i.deleted_at)
    .map(item => ({ item, at: new Date(item.done_at ?? item.updated_at ?? item.created_at ?? Date.now()) }))
    .sort((a, b) => b.at.getTime() - a.at.getTime()))
  if (!done?.length) return null
  const from = addDays(today, 1 - days), shown = done.filter(d => iso(d.at) >= from)
  const groups = new Map<string, typeof shown>()
  for (const d of shown) groups.set(iso(d.at), [...(groups.get(iso(d.at)) ?? []), d])
  return (
    <Card>
      <CardTitle right={<span className="num text-xs text-dim">{groups.get(today)?.length ?? 0} done today</span>}>History</CardTitle>
      {!shown.length && <p className="px-4 pb-3 text-sm text-dim">Nothing finished in the last {days} days.</p>}
      {[...groups].map(([d, rows]) => (
        <section key={d}>
          <h3 className="num border-y border-line bg-solid px-4 py-1.5 text-xs text-dim">{d === today ? 'Today' : d === addDays(today, -1) ? 'Yesterday' : fmtFull(d)}</h3>
          <ul className="divide-y divide-line">{rows.map(({ item, at }) => <ItemRow key={item.id} item={item} onEdit={onEdit} doneAt={`${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`} />)}</ul>
        </section>
      ))}
      {shown.length < done.length && <Button kind="ghost" className="w-full" onClick={() => setDays(days + 30)}>Show older</Button>}
    </Card>
  )
}
function ItemRow({ item, onEdit, showDate, doneAt }: { item: PlannerItem; onEdit: (i: PlannerItem) => void; showDate?: boolean; doneAt?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="px-4">
      <div className="flex min-h-12 items-center">
        <Check label={item.title} checked={item.is_done} onChange={() => toggle(item)} />
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cx('flex min-h-11 flex-1 items-center gap-2 text-left text-sm', item.is_done && 'text-dim line-through')}>
          {showDate && <span className="num text-xs text-dim">{fmtDay(item.scheduled_date!)}</span>}
          {item.scheduled_time && !doneAt && <span className="num text-xs">{item.scheduled_time}</span>}
          <span className="flex-1 break-words">{item.title}</span>
          {doneAt && <span className="num text-xs no-underline">{doneAt}</span>}
          <span aria-hidden className={cx('text-dim transition-transform', open && 'rotate-180')}>▾</span>
        </button>
        <button type="button" aria-label={item.saved ? `Remove ${item.title} from saved` : `Save ${item.title}`} aria-pressed={!!item.saved} title={item.saved ? 'Saved' : 'Save'}
          onClick={() => void setItemSaved(item, !item.saved)} className={cx('-mr-3 grid size-11 shrink-0 place-items-center', item.saved ? 'text-ink' : 'text-dim')}><BookmarkIcon filled={item.saved} /></button>
      </div>
      {open && (
        <div className="pb-3 pl-8">
          <p className="mb-3 whitespace-pre-wrap text-sm text-dim">{item.description || 'No description.'}</p>
          <div className="flex gap-2">
            <Button onClick={() => onEdit(item)}>Edit</Button>
            <Button onClick={async () => { await remove('planner_items', item.id); showToast({ text: 'Deleted', undo: () => void restore('planner_items', item.id) }) }}>Delete</Button>
          </div>
        </div>
      )}
    </li>
  )
}
function BrainDump() {
  const [text, setText] = useState('')
  const [rows, setRows] = useState<{ on: boolean; text: string }[] | null>(null)
  return (
    <Card className="self-start p-4">
      <h2 className="text-sm font-semibold">Clear your head</h2>
      <p className="mt-1 text-xs text-dim">One thing per line. Anything with a date or time lands in your plan.</p>
      <textarea rows={6} aria-label="Brain dump" className={cx(inputClass, 'my-3 py-2')} value={text} onChange={e => setText(e.target.value)} placeholder={'dentist tue 4pm\ngym tomorrow 7am\nbuy groceries'} />
      <Button kind="primary" className="w-full" disabled={!text.trim()} onClick={() => setRows(splitDump(text).map(t => ({ on: true, text: t })))}>Sort it</Button>
      {rows && (
        <Sheet title="Check before adding" onClose={() => setRows(null)}>
          <ul className="divide-y divide-line">
            {rows.map((r, i) => {
              const set = (p: Partial<typeof r>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...p } : x)))
              return (
                <li key={i} className="flex items-start py-2">
                  <Check label={`Include ${r.text}`} checked={r.on} onChange={on => set({ on })} />
                  <div className="flex-1"><input aria-label="Item text" className={inputClass} value={r.text} onChange={e => set({ text: e.target.value })} />
                    <p className="pt-1 text-xs text-dim">{describe(toDraft(parseQuickAdd(r.text)))}</p></div>
                </li>
              )
            })}
          </ul>
          <Button kind="primary" className="w-full" onClick={async () => {
            const add = rows.filter(r => r.on && r.text.trim())
            for (const r of add) await create('planner_items', toDraft(parseQuickAdd(r.text)))
            setRows(null)
            setText('')
            showToast({ text: `${add.length} added` })
          }}>Add {rows.filter(r => r.on).length} items</Button>
        </Sheet>
      )}
    </Card>
  )
}

const HOUR = 64
type CalProps = { view: View; day: string; now: { date: string; min: number }; setDay: (d: string) => void; openDay: (d: string) => void; onOpen: (i: PlannerItem) => void; active: boolean }
function Calendar({ view, day, now, setDay, openDay, onOpen, active }: CalProps) {
  const week = weekDays(day), range = view === 'month' ? monthGrid(day) : week
  const items = useLiveQuery(async () => (await db.planner_items.where('scheduled_date').between(range[0]!, range.at(-1)!, true, true).toArray())
    .filter(i => !i.deleted_at).sort((a, b) => (a.scheduled_time ?? '').localeCompare(b.scheduled_time ?? '')), [range[0], range.length])
  const touch = useRef(0)
  const on = (d: string) => (items ?? []).filter(i => i.scheduled_date === d)

  if (view === 'month') return (
    <div className="max-md:pb-20">
      <div className="num grid grid-cols-7 pb-1 text-center text-[10px] uppercase text-dim">{week.map(d => <span key={d}>{fmtWeekday(d)}</span>)}</div>
      <div className="grid grid-cols-7 overflow-hidden rounded-xl border border-line">
        {range.map((d, i) => {
          const list = on(d), outside = d.slice(0, 7) !== day.slice(0, 7)
          return (
            <div key={d} className={cx('relative min-h-16 min-w-0 border-line p-1 md:min-h-28', i % 7 > 0 && 'border-l', i > 6 && 'border-t', outside && 'opacity-40')}>
              {/* The whole square opens the day; items sit above it. */}
              <button type="button" aria-label={`${fmtFull(d)}, ${list.length} item${list.length === 1 ? '' : 's'}`} onClick={() => openDay(d)} className="absolute inset-0" />
              <span className={cx('num pointer-events-none relative grid size-7 place-items-center rounded-md text-sm', d === now.date && 'bg-ink font-bold text-inv')}>{Number(d.slice(8))}</span>
              <span className="pointer-events-none relative mt-1 flex flex-wrap gap-0.5 md:hidden">{list.slice(0, 4).map(x => <i key={x.id} className={cx('size-1.5 rounded-full', x.is_done ? 'bg-dim/50' : 'bg-ink')} />)}{list.length > 4 && <span className="num text-[9px] leading-none text-dim">+{list.length - 4}</span>}</span>
              <div className="relative hidden space-y-0.5 md:block">
                {list.slice(0, 3).map(x => <button key={x.id} type="button" onClick={() => onOpen(x)} className={cx('block w-full truncate rounded border border-line bg-card px-1.5 py-0.5 text-left text-xs', x.is_done && 'text-dim line-through')}>{x.scheduled_time && <span className="num mr-1 text-dim">{x.scheduled_time}</span>}{x.title}</button>)}
                {list.length > 3 && <span className="pointer-events-none block px-1.5 text-xs text-dim">+{list.length - 3} more</span>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )

  const strip = (
    <div className={cx('flex border-b border-line pb-2', view === 'week' && 'md:pl-12')}
      onTouchStart={e => { touch.current = e.touches[0]!.clientX }}
      onTouchEnd={e => { const dx = e.changedTouches[0]!.clientX - touch.current; if (Math.abs(dx) > 60) setDay(addDays(day, dx < 0 ? 7 : -7)) }}>
      {week.map(d => {
        const lit = view === 'day' ? d === day : d === now.date
        return (
          <button key={d} type="button" aria-label={fmtFull(d)} aria-pressed={d === day} onClick={() => (view === 'day' ? setDay(d) : openDay(d))}
            className={cx('num flex min-h-14 flex-1 flex-col items-center justify-center rounded-lg', lit ? 'bg-ink text-inv' : d === now.date && 'outline outline-1 -outline-offset-1 outline-dim')}>
            <span className="text-[10px] uppercase opacity-70">{fmtWeekday(d)}</span>
            <span className="text-base font-bold">{Number(d.slice(8))}</span>
            <i className={cx('size-1 rounded-full', on(d).length ? 'bg-current' : 'bg-transparent')} />
          </button>
        )
      })}
    </div>
  )
  if (view === 'day') return <div>{strip}<HourGrid days={[day]} on={on} now={now} onOpen={onOpen} active={active} /></div>
  return (
    <>
      <div className="max-md:hidden">{strip}<HourGrid days={week} on={on} now={now} onOpen={onOpen} active={active} /></div>
      {/* Seven columns do not fit a phone, so the week is a list there. */}
      <div className="space-y-2 pb-20 md:hidden">
        {week.map(d => (
          <Card key={d}>
            <button type="button" onClick={() => openDay(d)} className="flex min-h-11 w-full items-center justify-between px-4 text-sm font-semibold">
              <span>{fmtFull(d)}{d === now.date && <span className="ml-2 rounded bg-ink px-1.5 py-0.5 text-xs text-inv">Today</span>}</span><span aria-hidden className="text-dim">›</span>
            </button>
            {on(d).map(i => (
              <div key={i.id} className="flex items-center border-t border-line px-4">
                <Check label={i.title} checked={i.is_done} onChange={() => toggle(i)} />
                <button type="button" onClick={() => onOpen(i)} className={cx('flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left text-sm', i.is_done && 'text-dim line-through')}>
                  <span className="num w-14 shrink-0 text-xs text-dim">{i.scheduled_time ?? 'anytime'}</span><span className="truncate">{i.title}</span></button>
              </div>
            ))}
          </Card>
        ))}
      </div>
    </>
  )
}
function HourGrid({ days, on, now, onOpen, active }: { days: string[]; on: (d: string) => PlannerItem[]; now: { date: string; min: number }; onOpen: (i: PlannerItem) => void; active: boolean }) {
  const grid = useRef<HTMLDivElement>(null)
  const startMin = useRef(now.min)
  useEffect(() => {
    if (active) grid.current?.scrollTo(0, Math.max(0, (startMin.current / 60 - 1) * HOUR))
  }, [active])
  const cols = { gridTemplateColumns: `3rem repeat(${days.length}, minmax(0, 1fr))` }
  const columns = (render: (d: string) => React.ReactNode) => days.map(d => (
    <div key={d} className={cx('relative min-w-0 border-l border-line', days.length > 1 && d === now.date && 'bg-ink/[0.04]')}>{render(d)}</div>
  ))
  return (
    <>
      <div className="grid border-b border-line" style={cols}>
        <span className="num pt-3 text-[10px] text-dim">anytime</span>
        {columns(d => (
          <div className="min-h-11 space-y-1 p-1">
            {on(d).filter(i => !i.scheduled_time).map(i => (
              <button key={i.id} type="button" onClick={() => onOpen(i)} className={cx('block min-h-11 w-full rounded-md border border-line bg-card px-2 text-left text-xs md:min-h-7', i.is_done && 'text-dim line-through')}>{i.title}</button>
            ))}
          </div>
        ))}
      </div>
      <div ref={grid} className="h-[calc(100dvh-33rem-env(safe-area-inset-bottom)-env(safe-area-inset-top))] min-h-64 overflow-y-auto overscroll-contain md:h-[calc(100dvh-23rem)]">
        <div className="relative grid" style={{ ...cols, height: 24 * HOUR }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => <span key={h} className="num absolute -translate-y-1/2 text-[10px] text-dim" style={{ top: (h + 1) * HOUR }}>{(h + 1) % 12 || 12}{h + 1 < 12 ? 'am' : 'pm'}</span>)}
          </div>
          {columns(d => (
            <div className="absolute inset-0" style={{ background: `repeating-linear-gradient(#0000 0 ${HOUR - 1}px, var(--color-line) ${HOUR - 1}px ${HOUR}px)` }}>
              {layoutDay(on(d)).map(b => (
                <button key={b.item.id} type="button" onClick={() => onOpen(b.item)}
                  className={cx('absolute flex flex-col overflow-hidden rounded-md border border-dim/50 bg-soft px-2 py-1 text-left text-xs', b.item.is_done && 'text-dim line-through')}
                  style={{ top: (b.start / 60) * HOUR, height: Math.max(28, ((b.end - b.start) / 60) * HOUR - 2), left: `calc(${(b.col / b.cols) * 100}% + 2px)`, width: `calc(${100 / b.cols}% - 4px)` }}>
                  <span className="truncate font-semibold">{b.item.title}</span>
                  {b.end - b.start >= 40 && <span className="truncate text-dim">{fmtTime(b.item.scheduled_time!)} · {fmtDuration(b.item.duration_min ?? 60)}</span>}
                </button>
              ))}
              {d === now.date && <div aria-hidden className="pointer-events-none absolute inset-x-0 h-0.5 bg-ink" style={{ top: (now.min / 60) * HOUR }}><i className="absolute -left-1 -top-[3px] size-2 rounded-full bg-ink" /></div>}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

function Notes({ active }: { active: boolean }) {
  const notes = useLiveQuery(async () => (await db.notes.toArray()).filter(n => !n.deleted_at).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '')))
  const [id, setId] = useState<string | null>(null)
  const note = notes?.find(n => n.id === id)
  const add = async () => setId(await create('notes', { title: '', body_md: '' }))
  useAddAction(active, 'New note', () => void add())
  return (
    <div className="grid gap-3 md:grid-cols-[1fr_2fr]">
      <div className={cx('space-y-3', note && 'max-md:hidden')}>
        <Button kind="primary" className="w-full" onClick={() => void add()}>+ New note</Button>
        {!notes?.length && <p className="text-sm text-dim">No notes yet.</p>}
        {!!notes?.length && <Card><ul className="divide-y divide-line">{notes.map(n => (
          <li key={n.id}><button type="button" onClick={() => setId(n.id)} aria-current={n.id === id} className={cx('block min-h-14 w-full px-4 py-2 text-left', n.id === id && 'bg-soft')}>
            <span className="block truncate text-sm font-medium">{n.title || 'Untitled'}</span>
            <span className="block truncate text-xs text-dim">{n.created_at && fmtDay(n.created_at.slice(0, 10))} · {n.body_md.slice(0, 80) || 'Empty'}</span>
          </button></li>
        ))}</ul></Card>}
      </div>
      {note && <NoteEditor key={note.id} note={note} onClose={() => setId(null)} />}
    </div>
  )
}
function NoteEditor({ note, onClose }: { note: Note; onClose: () => void }) {
  const [f, set] = useState({ title: note.title ?? '', body_md: note.body_md })
  const latest = useRef(f), dirty = useRef(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const save = () => {
    clearTimeout(timer.current)
    if (dirty.current) void update('notes', note.id, latest.current)
    dirty.current = false
  }
  const change = (p: Partial<typeof f>) => {
    latest.current = { ...latest.current, ...p }
    dirty.current = true
    set(latest.current)
    clearTimeout(timer.current)
    timer.current = setTimeout(save, 600)
  }
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    const flush = () => saveRef.current()
    document.addEventListener('visibilitychange', flush)
    return () => { document.removeEventListener('visibilitychange', flush); flush() }
  }, [])
  return (
    <Card className="p-4">
      <div className="mb-2 flex justify-between"><Button kind="ghost" className="-ml-3" onClick={onClose}>‹ Close</Button>
        <Button kind="ghost" className="-mr-3" onClick={async () => { dirty.current = false; await remove('notes', note.id); onClose(); showToast({ text: 'Note deleted', undo: () => void restore('notes', note.id) }) }}>Delete</Button></div>
      <input aria-label="Title" className="w-full bg-transparent text-lg font-bold outline-none placeholder:text-dim/70" placeholder="Title" maxLength={200} value={f.title} onChange={e => change({ title: e.target.value })} />
      <textarea aria-label="Note" className="mt-2 min-h-[50dvh] w-full resize-none bg-transparent text-base outline-none placeholder:text-dim/70" placeholder="Write…" value={f.body_md} onChange={e => change({ body_md: e.target.value })} />
      <p className="num text-xs text-dim">{f.body_md.split(/\s+/).filter(Boolean).length} words · saved automatically</p>
    </Card>
  )
}
