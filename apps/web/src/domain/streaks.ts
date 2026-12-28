import { addDays, addMonths, monthStart, weekStart } from './dates'

export type Cadence = 'daily' | 'weekly' | 'monthly'
export const periodOf = (c: Cadence, d: string) => (c === 'daily' ? d : c === 'weekly' ? weekStart(d) : monthStart(d))
const prev = (c: Cadence, p: string) => (c === 'daily' ? addDays(p, -1) : c === 'weekly' ? addDays(p, -7) : addMonths(p, -1))

/** Consecutive completed periods. The current period never breaks a streak while it is still open. */
export function streak(cadence: Cadence, doneDates: Iterable<string>, today: string): number {
  const done = new Set([...doneDates].map(d => periodOf(cadence, d)))
  let p = periodOf(cadence, today), n = 0
  if (!done.has(p)) p = prev(cadence, p)
  while (done.has(p)) {
    n++
    p = prev(cadence, p)
  }
  return n
}

export function bestStreak(cadence: Cadence, doneDates: Iterable<string>): number {
  const done = new Set([...doneDates].map(d => periodOf(cadence, d)))
  let best = 0
  for (const day of done) {
    let n = 0
    for (let p = day; done.has(p); p = prev(cadence, p)) n++
    best = Math.max(best, n)
  }
  return best
}
/** Periods done out of periods available, from the day the habit started. */
export function completion(cadence: Cadence, doneDates: Iterable<string>, since: string, today: string): { done: number; of: number } {
  const periods = new Set([...doneDates].filter(d => d >= since && d <= today).map(d => periodOf(cadence, d)))
  let of = 0
  for (let p = periodOf(cadence, today); p >= periodOf(cadence, since); p = prev(cadence, p)) of++
  return { done: periods.size, of }
}

/** 0 none, 1 under half, 2 half or more, 3 all. */
export const level = (done: number, total: number) => (!total || !done ? 0 : done >= total ? 3 : done / total >= 0.5 ? 2 : 1)
