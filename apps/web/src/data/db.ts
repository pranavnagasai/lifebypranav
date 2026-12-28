import Dexie, { type EntityTable, type Table } from 'dexie'
import { DEFAULT_CATEGORIES } from '../domain/categories'
import type { Cadence } from '../domain/streaks'

type Base = { id: string; rev?: number; created_at?: string; updated_at?: string; deleted_at?: string | null }
export type Routine = Base & { title: string; time_of_day?: string | null; cadence: Cadence }
export type RoutineLog = Base & { routine_id: string; log_date: string; done: boolean }
export type Goal = Base & { title: string; horizon: 'week' | 'year'; unit?: string | null; target: number; current: number }
export type GoalLog = Base & { goal_id: string; log_date: string; value: number }
export type PlannerItem = Base & {
  title: string; description?: string | null; scheduled_date?: string | null; scheduled_time?: string | null
  duration_min?: number | null; is_done: boolean; done_at?: string | null
  /** Kept for good: finished tasks are otherwise erased the next day. */
  saved?: boolean
}
export type Note = Base & { title?: string | null; body_md: string }
export type Account = Base & { name: string; bank: 'SBI' | 'AXIS' | 'CASH'; last4?: string | null; last_balance?: number | null; balance_as_of?: string | null }
export type Category = Base & { kind: 'expense' | 'income'; name: string; keywords: string; sort: number }
export type Budget = Base & { month: string; amount: number }
export type Tx = Base & {
  account_id: string; tx_date: string; direction: 'debit' | 'credit'; amount: number; raw_narration: string
  merchant?: string | null; stmt_seq?: number | null; source: 'statement' | 'manual'
  flow: 'expense' | 'income' | 'refund' | 'cash_detail'; category: string; user_note?: string | null
  is_reviewed: boolean; location_label?: string | null
  /** Typed in as UPI or card: its statement row will replace it (merged_into). */
  awaiting_statement?: boolean; merged_into?: string | null
}
export type Bill = Base & { kind: 'bill' | 'income'; name: string; amount: number; category: string; cadence: 'once' | 'weekly' | 'monthly' | 'yearly'; due_date: string }
export type BillMark = Base & { bill_id: string; due_date: string; paid: boolean; atm_cash: boolean; tx_id?: string | null }
export type TxLink = Base & { out_tx_id?: string | null; in_tx_id?: string | null; status: 'auto' | 'suggested' | 'confirmed' | 'rejected'; matched_by: string }
export type Holding = Base & {
  asset_class: 'mf' | 'stock' | 'crypto'; name: string; units: number; avg_price?: number | null
  current_price: number; prev_price?: number | null; price_as_of?: string | null
}
export type NetWorth = Base & { snapshot_date: string; mf_inr: number; stocks_inr: number; crypto_inr: number }

export type Tables = {
  routines: Routine; routine_logs: RoutineLog; goals: Goal; goal_logs: GoalLog; planner_items: PlannerItem; notes: Note; accounts: Account
  budgets: Budget; categories: Category; transactions: Tx; transaction_links: TxLink; holdings: Holding; net_worth_daily: NetWorth
  bills: Bill; bill_marks: BillMark
}
export type TableName = keyof Tables
export type Op = 'upsert' | 'update' | 'delete' | 'restore'
export type Pending = { seq: number; mutationId: string; table: TableName; rowId: string; op: Op; fields: Record<string, unknown> }

export const db = new Dexie('monolith') as Dexie & { [K in TableName]: Table<Tables[K], string> } & {
  outbox: EntityTable<Pending, 'seq'>
  meta: Table<{ key: string; value: unknown }, string>
}
db.version(1).stores({
  routines: 'id', routine_logs: 'id, routine_id, log_date', goals: 'id', planner_items: 'id, scheduled_date', notes: 'id',
  accounts: 'id', budgets: 'id', transactions: 'id, tx_date', transaction_links: 'id', holdings: 'id',
  net_worth_daily: 'id, snapshot_date', outbox: '++seq', meta: 'key',
})
db.version(2).stores({ categories: 'id', goal_logs: 'id, goal_id' }).upgrade(tx => tx.table('categories').bulkPut(DEFAULT_CATEGORIES))
// A full re-read once, in case an older copy of the app synced past rows it had nowhere to put.
db.version(3).stores({ bills: 'id', bill_marks: 'id, bill_id' }).upgrade(tx => tx.table('meta').delete('cursor'))
db.on('populate', tx => tx.table('categories').bulkPut(DEFAULT_CATEGORIES))
export const TABLES: TableName[] = ['categories', 'routines', 'routine_logs', 'goals', 'goal_logs', 'planner_items', 'notes', 'accounts', 'budgets',
  'transactions', 'transaction_links', 'holdings', 'net_worth_daily', 'bills', 'bill_marks']
