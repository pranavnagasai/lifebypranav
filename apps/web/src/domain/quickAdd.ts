import { addDays, iso, weekday } from './dates'

export type Parsed = { title: string; date?: string; time?: string; durationMin?: number }

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY = '(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)'
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const re = (s: string) => new RegExp(s, 'i')

/** Reads one line of plain language, e.g. "Gym tomorrow 7am for 45 min". */
export function parseQuickAdd(text: string, now = new Date()): Parsed {
  let rest = ` ${text} `
  const take = (r: RegExp) => {
    const m = r.exec(rest)
    if (m) rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length)
    return m
  }
  const today = iso(now)
  const nowMin = now.getHours() * 60 + now.getMinutes()

  let durationMin: number | undefined
  const dur = take(/\bfor\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i)
  if (dur) durationMin = Math.min(1440, Math.max(5, Math.round(Number(dur[1]) * (/^h/i.test(dur[2]!) ? 60 : 1))))

  let min: number | undefined
  const ampm = take(/\b(?:at\s+)?(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?\s*(am|pm)\b/i)
  if (ampm) min = (Number(ampm[1]) % 12) * 60 + Number(ampm[2] ?? 0) + (/pm/i.test(ampm[3]!) ? 720 : 0)
  else {
    const h24 = take(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/i)
    if (h24) min = Number(h24[1]) * 60 + Number(h24[2])
    else if (take(/\b(?:at\s+)?noon\b/i)) min = 720
  }

  let date: string | undefined
  let m: RegExpExecArray | null
  if ((m = take(re(`\\b(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\b`)))) date = dayMonth(Number(m[1]), m[2]!, today)
  else if ((m = take(re(`\\b(?:on\\s+)?${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`)))) date = dayMonth(Number(m[2]), m[1]!, today)
  else if (take(/\b(?:tomorrow|tmrw|tmr)\b/i)) date = addDays(today, 1)
  else if (take(/\btoday\b/i)) date = today
  else if ((m = take(re(`\\b(?:(next)\\s+|(?:on|this)\\s+)?${DAY}\\b(?!-)`)))) {
    let ahead = (DAYS.indexOf(m[2]!.slice(0, 3).toLowerCase()) - weekday(today) + 7) % 7
    // Today's own weekday means today only while that time is still ahead.
    if (ahead === 0 && (m[1] || (min !== undefined && min <= nowMin))) ahead = 7
    date = addDays(today, ahead)
  }
  if (min !== undefined && !date) date = today

  const title = rest.replace(/\s+/g, ' ').trim().replace(/^(?:and|on|at)\s+|\s+(?:on|at|by)$/gi, '').replace(/^[,.\s]+|[,.\s]+$/g, '')
  return {
    title: title ? title[0]!.toUpperCase() + title.slice(1) : text.trim(),
    date,
    time: min === undefined ? undefined : `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`,
    durationMin: min === undefined ? undefined : (durationMin ?? 60),
  }
}

/** A day and month with no year means the next time it comes round. */
function dayMonth(day: number, name: string, today: string): string | undefined {
  const month = MONTHS.indexOf(name.slice(0, 3).toLowerCase())
  for (let y = Number(today.slice(0, 4)), i = 0; i < 5; i++) {
    const d = new Date(y + i, month, day)
    if (d.getMonth() === month && d.getDate() === day && iso(d) >= today) return iso(d)
  }
  return undefined
}

/** Brain dump: one item per line or comma. "and" alone is kept, since titles use it. */
export const splitDump = (text: string) =>
  text.split(/\n|,|;/).map(s => s.trim().replace(/^and\s+/i, '').replace(/[.\s]+$/, '')).filter(Boolean)
