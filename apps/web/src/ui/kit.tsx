'use client'
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { today } from '../domain/dates'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

export const Card = ({ className, ...p }: ComponentProps<'section'>) => (
  <section className={cx('rounded-2xl border border-line bg-card', className)} {...p} />
)
export const CardTitle = ({ children, right }: { children: ReactNode; right?: ReactNode }) => (
  <div className="flex min-h-11 items-center justify-between gap-2 px-4 pt-1">
    <h2 className="text-sm font-semibold">{children}</h2>
    {right}
  </div>
)
export function Button({ kind = 'plain', className, ...p }: ComponentProps<'button'> & { kind?: 'plain' | 'primary' | 'ghost' }) {
  return (
    <button type="button" className={cx(
      'min-h-11 rounded-full px-4 text-sm font-medium transition-opacity active:opacity-60 disabled:opacity-40',
      kind === 'primary' && 'bg-ink font-semibold text-inv',
      kind === 'plain' && 'border border-line bg-solid text-ink',
      kind === 'ghost' && 'text-dim', className)} {...p} />
  )
}
export const Page = ({ title, right, children }: { title?: ReactNode; right?: ReactNode; children: ReactNode }) => (
  <div className="mx-auto w-full max-w-6xl px-4 pb-6 md:px-6">
    {(title || right) && (
      <header className="flex min-h-14 items-center justify-between gap-3">
        <div className="text-xl font-bold">{title}</div>
        <div className="flex items-center gap-2 text-sm text-dim">{right}</div>
      </header>
    )}
    {children}
  </div>
)
export function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className="-ml-3 grid size-11 shrink-0 place-items-center">
      <span className={cx('grid size-5 place-items-center rounded border text-xs font-bold leading-none', checked ? 'border-ink bg-ink text-inv' : 'border-dim/50')}>
        {checked && '✕'}
      </span>
    </button>
  )
}
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="flex rounded-full bg-soft p-1">
      {options.map(([v, label]) => (
        <button key={v} type="button" role="tab" aria-selected={v === value} onClick={() => onChange(v)}
          className={cx('min-h-10 flex-1 rounded-full px-3 text-sm', v === value ? 'bg-ink font-semibold text-inv' : 'text-dim')}>{label}</button>
      ))}
    </div>
  )
}
export const inputClass = 'min-h-11 w-full rounded-xl border border-line bg-solid px-3 text-base text-ink placeholder:text-dim/70 focus:border-dim focus:outline-none'
export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block space-y-1"><span className="text-xs text-dim">{label}</span>{children}</label>
)
/** Bottom sheet on phones, centred dialog on desktop. Native <dialog> gives focus trapping and Escape. */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    if (!d.open) d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); onClose() }}
      onPointerDown={e => e.target === ref.current && onClose()}
      className={cx('sheet m-0 mt-auto max-h-[88dvh] w-full max-w-none overflow-y-auto rounded-t-3xl border border-line bg-solid p-0 text-ink backdrop:bg-black/40 md:m-auto md:rounded-3xl', wide ? 'md:max-w-3xl' : 'md:max-w-md')}>
      <div className="space-y-4 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <h2 className="text-lg font-bold">{title}</h2>
        {children}
      </div>
    </dialog>
  )
}

type Toast = { text: string; undo?: () => void }
let toast: Toast | null = null
let hide: ReturnType<typeof setTimeout>
const subs = new Set<() => void>()
export function showToast(t: Toast | null) {
  toast = t
  clearTimeout(hide)
  if (t) hide = setTimeout(() => showToast(null), 6000)
  subs.forEach(f => f())
}
export function Toaster() {
  const t = useSyncExternalStore(f => (subs.add(f), () => void subs.delete(f)), () => toast, () => null)
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-20 flex justify-center">
      {t && (
        <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-ink pl-4 text-sm text-inv">
          <span className="py-3">{t.text}</span>
          {t.undo ? <button type="button" className="min-h-11 px-4 font-bold underline" onClick={() => { t.undo!(); showToast(null) }}>Undo</button> : <span className="pr-4" />}
        </div>
      )}
    </div>
  )
}
/** Local date and minute that keep up with midnight and with the app returning from the background. */
export function useNow() {
  const read = () => {
    const d = new Date()
    return { date: today(), min: d.getHours() * 60 + d.getMinutes() }
  }
  const [now, setNow] = useState(read)
  useEffect(() => {
    const tick = () => document.visibilityState === 'visible' && setNow(o => { const n = read(); return n.min === o.min && n.date === o.date ? o : n })
    const i = setInterval(tick, 15_000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(i); document.removeEventListener('visibilitychange', tick) }
  }, [])
  return now
}
