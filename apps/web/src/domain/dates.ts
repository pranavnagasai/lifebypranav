/** All calendar dates are local 'YYYY-MM-DD' strings; times are 'HH:MM'. */
const pad = (n: number) => String(n).padStart(2, '0')
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const parseIso = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y!, m! - 1, d!)
}
export const today = () => iso(new Date())
export const addDays = (s: string, n: number) => {
  const d = parseIso(s)
  d.setDate(d.getDate() + n)
  return iso(d)
}
/** Monday = 0 ... Sunday = 6 */
export const weekday = (s: string) => (parseIso(s).getDay() + 6) % 7
export const weekStart = (s: string) => addDays(s, -weekday(s))
export const weekDays = (s: string) => Array.from({ length: 7 }, (_, i) => addDays(weekStart(s), i))
/** Whole weeks, Monday first, covering the month of `s`. */
export const monthGrid = (s: string) => {
  const first = weekStart(monthStart(s)), end = addDays(weekStart(addDays(addMonths(s, 1), -1)), 6), out: string[] = []
  for (let d = first; d <= end; d = addDays(d, 1)) out.push(d)
  return out
}
export const monthStart = (s: string) => s.slice(0, 7) + '-01'
export const addMonths = (s: string, n: number) => {
  const d = parseIso(monthStart(s))
  d.setMonth(d.getMonth() + n)
  return iso(d)
}
const fmt = (o: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('en-GB', o)
  return (s: string) => f.format(parseIso(s))
}
export const fmtDay = fmt({ day: 'numeric', month: 'short' })
export const fmtFull = fmt({ weekday: 'short', day: 'numeric', month: 'short' })
export const fmtWeekday = fmt({ weekday: 'short' })
export const fmtMonth = fmt({ month: 'long', year: 'numeric' })
export const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
export const fromMin = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`
export const fmtTime = (t: string) => {
  const m = toMin(t), h = Math.floor(m / 60)
  return `${h % 12 || 12}:${pad(m % 60)} ${h < 12 ? 'am' : 'pm'}`
}
export const fmtDuration = (m: number) =>
  m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`
