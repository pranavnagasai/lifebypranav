'use client'
import { useState } from 'react'
import { percent, type Slice } from '../domain/slices'
import { cx } from './kit'

const R = 48, C = 2 * Math.PI * R

/** A ring with its figures written beside it, so nothing depends on telling colours apart. */
export function Donut({ slices, title, total, format, onPick, picked }: {
  slices: Slice[]; title: string; total: { label: string; value: string }; format: (n: number) => string
  onPick?: (label: string) => void; picked?: string | null
}) {
  const [over, setOver] = useState<string | null>(null)
  const sum = slices.reduce((n, s) => n + s.value, 0)
  const lit = slices.find(s => s.label === (over ?? picked))
  const gap = slices.filter(s => s.value > 0).length > 1 ? 2 : 0
  let done = 0
  return (
    <div className="flex items-center gap-4">
      <div className="relative size-36 shrink-0">
        <svg viewBox="0 0 120 120" className="size-full -rotate-90" role="img" aria-label={`${title}: ${slices.map(s => `${s.label} ${format(s.value)}`).join(', ') || 'nothing yet'}`}>
          <circle cx="60" cy="60" r={R} fill="none" stroke="var(--color-soft)" strokeWidth="16" />
          {slices.map(s => {
            const len = sum ? (s.value / sum) * C : 0, at = done
            done += len
            return <circle key={s.label} cx="60" cy="60" r={R} fill="none" stroke={s.color} strokeWidth="16" strokeDasharray={`${Math.max(0.5, len - gap)} ${C}`} strokeDashoffset={-at}
              opacity={lit && lit.label !== s.label ? 0.3 : 1} onPointerEnter={() => setOver(s.label)} onPointerLeave={() => setOver(null)} onClick={() => onPick?.(s.label)} className={onPick && 'cursor-pointer'} />
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-5 text-center">
          <span className="w-full truncate text-[11px] text-dim">{lit ? lit.label : total.label}</span>
          <span className="num text-base font-bold leading-tight">{lit ? format(lit.value) : total.value}</span>
        </div>
      </div>
      <ul className="min-w-0 flex-1">
        {slices.map(s => {
          const row = (<>
            <i aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            <span className="num text-right"><span className="block font-semibold">{format(s.value)}</span><span className="block text-dim">{percent(s.value, sum)}</span></span>
          </>)
          return (
            <li key={s.label} onPointerEnter={() => setOver(s.label)} onPointerLeave={() => setOver(null)}>
              {onPick ? <button type="button" aria-pressed={picked === s.label} onClick={() => onPick(s.label)} className={cx('flex min-h-11 w-full items-center gap-2 text-left text-xs', picked && picked !== s.label && 'opacity-50')}>{row}</button>
                : <div className="flex min-h-11 items-center gap-2 text-xs">{row}</div>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
