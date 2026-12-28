/** Money is integer paise in the app and a decimal string on the wire. Never a float. */
export function toPaise(s: string): number | null {
  const m = /^(-?)(\d{1,12})(?:\.(\d{1,2})0*)?$/.exec(s.replace(/[,\s₹]/g, ''))
  if (!m) return null
  const v = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'))
  return m[1] ? -v : v
}
export const fromPaise = (p: number) => {
  const a = Math.abs(p)
  return `${p < 0 ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`
}
const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })
const exact = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 })
/** Shows paise only when there are any. */
export const inr = (p: number) => '₹' + (p % 100 ? exact : whole).format(p / 100)
export const inrWhole = (p: number) => '₹' + whole.format(Math.round(p / 100))
