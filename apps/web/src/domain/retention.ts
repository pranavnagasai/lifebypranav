import type { PlannerItem, Tx } from '../data/db'
import { addDays, iso, parseIso } from './dates'

/** The same rules the server applies (apps/api/app/retention.py). What matches is erased for good. */

/** Finished on an earlier day and not saved. Unfinished tasks carry over until they are done. */
export function taskExpired(i: PlannerItem, today: string): boolean {
  if (!i.is_done || i.saved) return false
  const finished = iso(new Date(i.done_at ?? i.updated_at ?? i.created_at ?? Date.now()))
  return [finished, i.scheduled_date ?? ''].sort()[1]! < today
}
/** The same day last year. Expenses dated before it are erased. */
export function expenseCutoff(today: string): string {
  const d = parseIso(today), month = d.getMonth()
  d.setFullYear(d.getFullYear() - 1)
  return d.getMonth() === month ? iso(d) : addDays(iso(d), -1) // 29 February
}
export const expenseExpired = (t: Tx, today: string) => t.direction === 'debit' && t.tx_date < expenseCutoff(today)
