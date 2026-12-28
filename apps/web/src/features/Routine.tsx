'use client'
import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useState } from 'react'
import { db, type Goal, type GoalLog, type Routine as R } from '../data/db'
import { create, remove, restore, saveGoal, setRoutineDone, update } from '../data/repo'
import { addDays, fmtFull, fmtTime, iso, weekStart } from '../domain/dates'
import { bestStreak, completion, level, periodOf, streak, type Cadence } from '../domain/streaks'
import { useAddAction } from '../shell/addAction'
import { Button, Card, CardTitle, Check, cx, Field, inputClass, Page, Segmented, Sheet, showToast, useNow } from '../ui/kit'
import { LineChart } from '../ui/LineChart'

const SHADE = ['bg-soft', 'bg-accent/35', 'bg-accent/65', 'bg-accent']
const LEVELS = ['Missed', 'Under half', 'Half or more', 'All done']

export default function Routine({ active }: { active: boolean }) {
  const { date } = useNow()
  const [year, setYear] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const [edit, setEdit] = useState<R | 'new' | null>(null)
  const [goal, setGoal] = useState<Goal | 'new' | null>(null)
  const data = useLiveQuery(async () => {
    const live = <T extends { deleted_at?: string | null }>(x: T[]) => x.filter(r => !r.deleted_at)
    return {
      routines: live(await db.routines.toArray()).sort((a, b) => (a.time_of_day ?? '99').localeCompare(b.time_of_day ?? '99') || a.title.localeCompare(b.title)),
      logs: live(await db.routine_logs.toArray()).filter(l => l.done),
      goals: live(await db.goals.toArray()),
      goalLogs: live(await db.goal_logs.toArray()).sort((a, b) => a.log_date.localeCompare(b.log_date)),
    }
  })
  const stats = useMemo(() => {
    if (!data) return null
    const byRoutine = new Map<string, string[]>(), byDay = new Map<string, Set<string>>()
    for (const l of data.logs) {
      byRoutine.set(l.routine_id, [...(byRoutine.get(l.routine_id) ?? []), l.log_date])
      byDay.set(l.log_date, (byDay.get(l.log_date) ?? new Set()).add(l.routine_id))
    }
    const daily = data.routines.filter(r => r.cadence === 'daily').map(r => ({ id: r.id, from: r.created_at ? iso(new Date(r.created_at)) : date }))
    const day = (d: string) => {
      const due = daily.filter(r => r.from <= d || byDay.get(d)?.has(r.id))
      return { done: due.filter(r => byDay.get(d)?.has(r.id)).length, total: due.length }
    }
    return { byRoutine, day }
  }, [data, date])
  useAddAction(active, 'New habit', () => setEdit('new'))
  if (!data || !stats) return null

  const weeks = year ? 53 : 12
  const first = addDays(weekStart(date), -7 * (weeks - 1))
  const cells = Array.from({ length: weeks * 7 }, (_, i) => addDays(first, i))
  const sums = cells.filter(d => d <= date).map(stats.day)
  const total = sums.reduce((n, d) => n + d.total, 0)
  const pct = total ? Math.round((sums.reduce((n, d) => n + d.done, 0) / total) * 100) : 0
  const best = Math.max(0, ...data.routines.map(r => streak(r.cadence, stats.byRoutine.get(r.id) ?? [], date)))

  const habit = data.routines.find(x => x.id === sel), picked = data.goals.find(x => x.id === sel)
  // The graph sits above the lists, so bring it into view on a phone.
  const choose = (id: string) => {
    setSel(sel === id ? null : id)
    if (sel !== id) window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const closeButton = <Button kind="ghost" className="-mr-3" onClick={() => setSel(null)}>Show overall</Button>

  return (
    <Page title="Habits and goals" right={<span className="num text-xs">{best} streak · {pct}%</span>}>
      <div className="grid gap-3 lg:grid-cols-2">
        {habit ? (
          <Card className="lg:col-span-2">
            <CardTitle right={closeButton}>{habit.title}</CardTitle>
            <HabitGraph habit={habit} dates={stats.byRoutine.get(habit.id) ?? []} cells={cells} date={date} year={year} />
            <div className="flex gap-2 px-4 pb-4"><Button onClick={() => setYear(!year)}>{year ? 'Show 12 weeks' : 'Show year'}</Button><Button onClick={() => setEdit(habit)}>Edit habit</Button></div>
          </Card>
        ) : picked ? (
          <Card className="lg:col-span-2">
            <CardTitle right={closeButton}>{picked.title}</CardTitle>
            <GoalGraph key={picked.id} goal={picked} logs={data.goalLogs.filter(l => l.goal_id === picked.id)} date={date} onEdit={() => setGoal(picked)} />
          </Card>
        ) : (
        <Card className="lg:col-span-2">
          <CardTitle right={<Button kind="ghost" className="-mr-3" onClick={() => setYear(!year)}>{year ? 'Show 12 weeks' : 'Show year'}</Button>}>Overall, {year ? 'last 12 months' : 'last 12 weeks'}</CardTitle>
          <div className="overflow-x-auto px-4 pb-3">
            <div role="img" aria-label={`Consistency ${pct}% over ${weeks} weeks`} className={cx('grid grid-flow-col grid-rows-7 gap-[3px]', year && 'min-w-[640px]')} style={{ gridAutoColumns: 'minmax(0,1fr)' }}>
              {cells.map(d => {
                const s = stats.day(d), l = level(s.done, s.total)
                return <div key={d} title={`${fmtFull(d)}: ${s.done} of ${s.total}`} className={cx('h-3 rounded-[2px]', d > date ? 'bg-transparent' : SHADE[l], d === date && 'outline outline-1 outline-offset-1 outline-dim')} />
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-dim">
              {LEVELS.map((l, i) => <span key={l} className="flex items-center gap-1.5"><i className={cx('size-2.5 rounded-[2px] border border-line', SHADE[i])} />{l}</span>)}
            </div>
          </div>
        </Card>
        )}
        <Card className="self-start">
          <CardTitle right={<Button kind="ghost" className="-mr-3" onClick={() => setEdit('new')}>+ Add</Button>}>Habits</CardTitle>
          {!data.routines.length && <p className="px-4 pb-4 text-sm text-dim">Add the habits you want to keep. Each tick fills in the map above.</p>}
          <ul className="divide-y divide-line">
            {data.routines.map(r => {
              const dates = stats.byRoutine.get(r.id) ?? []
              const doneOn = dates.filter(d => periodOf(r.cadence, d) === periodOf(r.cadence, date))
              const n = streak(r.cadence, dates, date)
              return (
                <li key={r.id} className={cx('flex min-h-12 items-center px-4', sel === r.id && 'bg-soft')}>
                  <Check label={r.title} checked={doneOn.length > 0} onChange={v => { if (v) void setRoutineDone(r.id, date, true); else doneOn.forEach(d => void setRoutineDone(r.id, d, false)) }} />
                  <button type="button" className="flex min-h-11 flex-1 items-center justify-between gap-3 text-left text-sm" aria-pressed={sel === r.id} onClick={() => choose(r.id)}>
                    <span>{r.title}{r.time_of_day && <span className="num ml-2 text-xs text-dim">{fmtTime(r.time_of_day)}</span>}</span>
                    <span className="num text-xs text-dim">{n}{{ daily: 'd', weekly: 'w', monthly: 'm' }[r.cadence]}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </Card>
        <Card className="self-start">
          <CardTitle right={<Button kind="ghost" className="-mr-3" onClick={() => setGoal('new')}>+ Add</Button>}>Goals</CardTitle>
          {!data.goals.length && <p className="px-4 pb-4 text-sm text-dim">Track weekly and yearly targets, such as savings or deep work hours.</p>}
          {data.goals.map(g => {
            const p = Math.min(100, Math.round((g.current / g.target) * 100))
            return (
              <button key={g.id} type="button" aria-pressed={sel === g.id} onClick={() => choose(g.id)} className={cx('block min-h-14 w-full px-4 py-2 text-left', sel === g.id && 'bg-soft')}>
                <span className="flex justify-between gap-3 text-sm"><span>{g.title}</span>
                  <span className="num text-xs text-dim">{g.current.toLocaleString('en-IN')} / {g.target.toLocaleString('en-IN')} {g.unit}</span></span>
                <span role="progressbar" aria-valuenow={p} aria-label={g.title} className="mt-2 block h-1.5 rounded bg-soft"><span className="block h-full rounded bg-accent" style={{ width: `${p}%` }} /></span>
              </button>
            )
          })}
        </Card>
      </div>
      {edit && <RoutineSheet item={edit === 'new' ? null : edit} next={data.routines.length + 1} onClose={() => setEdit(null)} />}
      {goal && <GoalSheet item={goal === 'new' ? null : goal} next={data.goals.length + 1} date={date} onClose={() => setGoal(null)} />}
    </Page>
  )
}

function HabitGraph({ habit, dates, cells, date, year }: { habit: R; dates: string[]; cells: string[]; date: string; year: boolean }) {
  const done = new Set(dates), unit = { daily: 'd', weekly: 'w', monthly: 'm' }[habit.cadence], period = { daily: 'days', weekly: 'weeks', monthly: 'months' }[habit.cadence]
  const created = habit.created_at ? iso(new Date(habit.created_at)) : date
  const since = dates.reduce((a, d) => (d < a ? d : a), created)
  const c = completion(habit.cadence, dates, since, date), pct = c.of ? Math.round((c.done / c.of) * 100) : 0
  return (
    <div className="overflow-x-auto px-4 pb-3">
      <dl className="mb-3 grid max-w-md grid-cols-3 gap-2">
        {[['Streak', `${streak(habit.cadence, dates, date)}${unit}`], ['Best', `${bestStreak(habit.cadence, dates)}${unit}`], ['Done', `${pct}%`]].map(([k, v]) => <div key={k}><dt className="text-xs text-dim">{k}</dt><dd className="num text-lg font-bold">{v}</dd></div>)}
      </dl>
      <div role="img" aria-label={`${habit.title}: done ${c.done} of ${c.of} ${period}`} className={cx('grid grid-flow-col grid-rows-7 gap-[3px]', year && 'min-w-[640px]')} style={{ gridAutoColumns: 'minmax(0,1fr)' }}>
        {cells.map(d => <div key={d} title={`${fmtFull(d)}: ${done.has(d) ? 'done' : d < since ? 'not started' : 'not done'}`}
          className={cx('h-3 rounded-[2px]', d > date ? 'bg-transparent' : done.has(d) ? 'bg-accent' : d < since ? 'border border-line' : 'bg-soft', d === date && 'outline outline-1 outline-offset-1 outline-dim')} />)}
      </div>
      <p className="mt-3 text-xs text-dim">Done {c.done} of {c.of} {period} since {fmtFull(since)}. White is done.</p>
    </div>
  )
}
function GoalGraph({ goal, logs, date, onEdit }: { goal: Goal; logs: GoalLog[]; date: string; onEdit: () => void }) {
  const [v, setV] = useState('')
  const fmt = (n: number) => `${n.toLocaleString('en-IN')}${goal.unit ? ` ${goal.unit}` : ''}`
  const points = logs.map(l => ({ date: l.log_date, value: l.value }))
  // A goal keeps its value until the next update, so the line runs on to today.
  if (points.length && points.at(-1)!.date < date) points.push({ date, value: goal.current })
  return (
    <div className="px-4 pb-4">
      <p className="num text-lg font-bold">{fmt(goal.current)} <span className="text-sm font-normal text-dim">of {fmt(goal.target)} · {Math.round((goal.current / goal.target) * 100)}%</span></p>
      <LineChart join points={points} from={points[0]?.date ?? date} to={date} format={fmt} target={goal.target} caption={points[0] ? `Since ${fmtFull(points[0].date)}. Dashed line is the target` : ''} empty="The line starts tomorrow. Update your progress as you go." />
      <form className="flex gap-2" onSubmit={async e => {
        e.preventDefault()
        await saveGoal(goal.id, { title: goal.title, horizon: goal.horizon, unit: goal.unit, target: goal.target, current: Number(v) }, date)
        setV('')
      }}>
        <input className={inputClass} type="number" step="0.01" min="0" required aria-label="Progress so far" placeholder={`So far: ${goal.current}`} value={v} onChange={e => setV(e.target.value)} />
        <Button type="submit" kind="primary">Update</Button><Button onClick={onEdit}>Edit</Button>
      </form>
    </div>
  )
}

function RoutineSheet({ item, next, onClose }: { item: R | null; next: number; onClose: () => void }) {
  const [title, setTitle] = useState(item?.title ?? '')
  const [time, setTime] = useState(item?.time_of_day ?? '')
  const [cadence, setCadence] = useState<Cadence>(item?.cadence ?? 'daily')
  const fallback = `${{ daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[cadence]} habit ${next}`
  return (
    <Sheet title={item ? 'Edit habit' : 'New habit'} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        const f = { title: title.trim() || fallback, time_of_day: time || null, cadence }
        await (item ? update('routines', item.id, f) : create('routines', f))
        onClose()
      }}>
        <Field label="Habit"><input className={inputClass} autoFocus={!item} maxLength={120} value={title} onChange={e => setTitle(e.target.value)} placeholder={`Optional. Empty saves it as “${fallback}”`} /></Field>
        <Segmented value={cadence} onChange={setCadence} options={[['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']]} />
        <Field label="Time (optional)"><input type="time" className={inputClass} value={time} onChange={e => setTime(e.target.value)} /></Field>
        <div className="flex gap-2">
          {item && <Button onClick={async () => { await remove('routines', item.id); onClose(); showToast({ text: 'Habit deleted', undo: () => void restore('routines', item.id) }) }}>Delete</Button>}
          <Button type="submit" kind="primary" className="flex-1">Save</Button>
        </div>
      </form>
    </Sheet>
  )
}
function GoalSheet({ item, next, date, onClose }: { item: Goal | null; next: number; date: string; onClose: () => void }) {
  const [f, set] = useState({ title: item?.title ?? '', horizon: item?.horizon ?? 'year' as Goal['horizon'], unit: item?.unit ?? '', target: String(item?.target ?? ''), current: String(item?.current ?? '') })
  const fallback = `${f.horizon === 'week' ? 'Weekly' : 'Yearly'} goal ${next}`
  return (
    <Sheet title={item ? 'Edit goal' : 'New goal'} onClose={onClose}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault()
        // An empty target means a percentage: 0 to 100 %.
        const v = { title: f.title.trim() || fallback, horizon: f.horizon, unit: f.target ? f.unit.trim() || null : f.unit.trim() || '%', target: Number(f.target) || 100, current: Number(f.current) || 0 }
        await saveGoal(item?.id ?? null, v, date)
        onClose()
      }}>
        <Field label="Goal"><input className={inputClass} autoFocus={!item} maxLength={120} value={f.title} onChange={e => set({ ...f, title: e.target.value })} placeholder={`Optional. Empty saves it as “${fallback}”`} /></Field>
        <Segmented value={f.horizon} onChange={horizon => set({ ...f, horizon })} options={[['week', 'This week'], ['year', 'This year']]} />
        <div className="grid grid-cols-3 gap-2">
          <Field label="So far"><input className={inputClass} type="number" step="0.01" min="0" placeholder="0" value={f.current} onChange={e => set({ ...f, current: e.target.value })} /></Field>
          <Field label="Target"><input className={inputClass} type="number" step="0.01" min="0.01" placeholder="100" value={f.target} onChange={e => set({ ...f, target: e.target.value })} /></Field>
          <Field label="Unit"><input className={inputClass} maxLength={12} value={f.unit} onChange={e => set({ ...f, unit: e.target.value })} placeholder={f.target ? 'none' : '%'} /></Field>
        </div>
        <div className="flex gap-2">
          {item && <Button onClick={async () => { await remove('goals', item.id); onClose(); showToast({ text: 'Goal deleted', undo: () => void restore('goals', item.id) }) }}>Delete</Button>}
          <Button type="submit" kind="primary" className="flex-1">Save</Button>
        </div>
      </form>
    </Sheet>
  )
}
