'use client'
import { useState } from 'react'
import { addDays, fmtDay, parseIso } from '../domain/dates'

/** `join`: a value holds until it is next changed (goals). Otherwise missing days leave a gap instead of an invented line. */
export function LineChart({ points, from, to, format, caption, empty, target, join }: {
  points: { date: string; value: number }[]; from: string; to: string; format: (n: number) => string; caption: string; empty: string; target?: number; join?: boolean
}) {
  const [at, setAt] = useState<number | null>(null)
  if (points.length < 2) return <p className="my-4 rounded-xl border border-dashed border-line p-6 text-center text-sm text-dim">{empty}</p>
  const W = 600, H = 140, t0 = parseIso(from).getTime(), span = Math.max(1, parseIso(to).getTime() - t0)
  const vals = points.map(p => p.value), all = target === undefined ? vals : [...vals, target, 0], lo = Math.min(...all), hi = Math.max(...all)
  const y = (v: number) => (hi === lo ? H / 2 : H - 10 - ((v - lo) / (hi - lo)) * (H - 20))
  const pts = points.map(p => ({ ...p, x: ((parseIso(p.date).getTime() - t0) / span) * W, y: y(p.value) }))
  const d = pts.map((p, i) => `${i && (join || addDays(pts[i - 1]!.date, 1) === p.date) ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')
  const sel = at === null ? null : pts[at]
  return (
    <figure className="my-4">
      <figcaption className="num h-5 text-xs text-dim">{sel ? `${fmtDay(sel.date)} · ${format(sel.value)}` : caption}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-36 w-full touch-pan-y" role="img" aria-label={`${caption}: from ${format(vals[0]!)} to ${format(vals.at(-1)!)}`}
        onPointerLeave={() => setAt(null)} onPointerMove={e => {
          const b = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - b.left) / b.width) * W
          setAt(pts.reduce((best, p, i) => (Math.abs(p.x - x) < Math.abs(pts[best]!.x - x) ? i : best), 0))
        }}>
        {target !== undefined && <line x1="0" x2={W} y1={y(target)} y2={y(target)} stroke="var(--color-dim)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
        {sel && <line x1={sel.x} x2={sel.x} y1="0" y2={H} stroke="var(--color-dim)" vectorEffect="non-scaling-stroke" />}
        <path d={d} fill="none" stroke="var(--color-accent)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {pts.map(p => <path key={p.date} d={`M${p.x} ${p.y}h0.01`} stroke="var(--color-accent)" strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
      </svg>
    </figure>
  )
}
