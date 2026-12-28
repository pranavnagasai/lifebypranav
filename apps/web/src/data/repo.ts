import { FALLBACK } from '../domain/categories'
import { db, type Category, type PlannerItem, type TableName, type Tables } from './db'
import { scheduleSync } from './sync'

/** Every write updates the screen's data and the outbox in one transaction, so neither can be lost alone. */
async function write<T extends TableName>(table: T, rowId: string, op: 'upsert' | 'update' | 'delete' | 'restore', fields: object) {
  await db.transaction('rw', db.table(table), db.outbox, async () => {
    const t = db.table(table)
    if (op === 'upsert') {
      const old = await t.get(rowId)
      await t.put({ created_at: new Date().toISOString(), ...old, ...fields, id: rowId })
    } else if (op === 'update') await t.update(rowId, fields)
    else await t.update(rowId, { deleted_at: op === 'delete' ? new Date().toISOString() : null })
    await db.outbox.add({ mutationId: crypto.randomUUID(), table, rowId, op, fields: fields as Record<string, unknown> })
  })
  scheduleSync()
}
type Fields<T extends TableName> = Omit<Tables[T], 'id' | 'rev' | 'created_at' | 'updated_at' | 'deleted_at'>
export async function create<T extends TableName>(table: T, fields: Fields<T>, id: string = crypto.randomUUID()) {
  await write(table, id, 'upsert', fields)
  return id
}
export const update = <T extends TableName>(table: T, id: string, fields: Partial<Fields<T>>) => write(table, id, 'update', fields)
export const remove = (table: TableName, id: string) => write(table, id, 'delete', {})
export const restore = (table: TableName, id: string) => write(table, id, 'restore', {})

/** Same routine + date gives the same id on every device, so two devices cannot create two logs. */
const dated = (prefix28: string, date: string) => prefix28.slice(0, 28) + date.replaceAll('-', '')
export const setRoutineDone = (routine_id: string, log_date: string, done: boolean) =>
  create('routine_logs', { routine_id, log_date, done }, dated(routine_id, log_date))
/** Saves the goal and today's point on its graph together. */
export async function saveGoal(id: string | null, v: Fields<'goals'>, date: string) {
  const goalId = id ?? crypto.randomUUID()
  await db.transaction('rw', db.goals, db.goal_logs, db.outbox, async () => {
    await (id ? update('goals', id, v) : create('goals', v, goalId))
    await create('goal_logs', { goal_id: goalId, log_date: date, value: v.current }, dated(goalId, date))
  })
  return goalId
}
export const setItemDone = (id: string, done: boolean) =>
  update('planner_items', id, { is_done: done, done_at: done ? new Date().toISOString() : null })
/** Saved tasks are never cleared. The whole task is sent, so saving also brings back one the server has just erased. */
export const setItemSaved = (i: PlannerItem, saved: boolean) =>
  create('planner_items', {
    title: i.title, description: i.description ?? null, scheduled_date: i.scheduled_date ?? null, scheduled_time: i.scheduled_time ?? null,
    duration_min: i.duration_min ?? null, is_done: i.is_done, done_at: i.done_at ?? null, saved,
  }, i.id)
export const setBudget = (month: string, amount: number) =>
  create('budgets', { month, amount }, dated('00000000-0000-4000-8001-0000', month))
export const setNetWorth = (snapshot_date: string, v: { mf_inr: number; stocks_inr: number; crypto_inr: number }) =>
  create('net_worth_daily', { snapshot_date, ...v }, dated('00000000-0000-4000-8002-0000', snapshot_date))

export const CASH_ID = '00000000-0000-4000-8000-00000000ca54'
/** A payment or earning typed in by hand. Always belongs to the Cash account. */
export async function addManual(v: {
  tx_date: string; amount: number; merchant: string; category: string; user_note: string | null
  direction: 'debit' | 'credit'; flow: 'expense' | 'income' | 'cash_detail'; awaiting_statement?: boolean
}) {
  // `source` is decided by the server, so it is set locally but not sent.
  if (!(await db.accounts.get(CASH_ID))) await write('accounts', CASH_ID, 'upsert', { name: 'Cash', bank: 'CASH' })
  const id = crypto.randomUUID()
  await write('transactions', id, 'upsert', { ...v, account_id: CASH_ID, raw_narration: v.merchant, is_reviewed: true })
  await db.transactions.update(id, { source: 'manual' })
  return id
}

/** Your own tick for one due date of a bill. */
export const setMark = (bill_id: string, due_date: string, paid: boolean, more: { atm_cash?: boolean; tx_id?: string | null } = {}) =>
  create('bill_marks', { bill_id, due_date, paid, atm_cash: false, tx_id: null, ...more }, dated(bill_id, due_date))

export const addCategory = (kind: Category['kind'], name: string, keywords = '') =>
  create('categories', { kind, name: name.trim(), keywords, sort: 1000 })
/** Transactions store the group's name, so renaming or deleting a group moves its transactions too. */
async function moveTransactions(from: Category, to: string) {
  const direction = from.kind === 'expense' ? 'debit' : 'credit'
  for (const t of await db.transactions.filter(t => t.category === from.name && t.direction === direction).toArray())
    await update('transactions', t.id, { category: to })
  const kind = from.kind === 'expense' ? 'bill' : 'income'
  for (const b of await db.bills.filter(b => b.category === from.name && b.kind === kind).toArray())
    await update('bills', b.id, { category: to })
}
export const saveCategory = (c: Category, name: string, keywords: string) =>
  db.transaction('rw', db.categories, db.transactions, db.bills, db.outbox, async () => {
    await update('categories', c.id, { name: name.trim(), keywords })
    if (name.trim() !== c.name) await moveTransactions(c, name.trim())
  })
export const deleteCategory = (c: Category) =>
  db.transaction('rw', db.categories, db.transactions, db.bills, db.outbox, async () => {
    await moveTransactions(c, FALLBACK[c.kind])
    await remove('categories', c.id)
  })
