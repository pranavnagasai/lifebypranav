import { fromPaise, toPaise } from '../domain/money'
import type { TableName } from './db'

const PAISE: Partial<Record<TableName, string[]>> = {
  accounts: ['last_balance'], budgets: ['amount'], bills: ['amount'], transactions: ['amount', 'balance_after'],
  net_worth_daily: ['mf_inr', 'stocks_inr', 'crypto_inr'],
}
const NUMBER: Partial<Record<TableName, string[]>> = {
  goals: ['target', 'current'], goal_logs: ['value'], holdings: ['units', 'avg_price', 'current_price', 'prev_price'],
}
type Row = Record<string, unknown>
const map = (table: TableName, row: Row, paise: (v: never) => unknown, num: (v: never) => unknown) => {
  const out = { ...row }
  for (const k of PAISE[table] ?? []) if (out[k] != null) out[k] = paise(out[k] as never)
  for (const k of NUMBER[table] ?? []) if (out[k] != null) out[k] = num(out[k] as never)
  return out
}
export const fromWire = (t: TableName, r: Row) => map(t, r, (v: string) => toPaise(v), (v: string) => Number(v))
export const toWire = (t: TableName, r: Row) => map(t, r, (v: number) => fromPaise(v), (v: number) => String(v))
