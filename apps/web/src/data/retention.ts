import { today } from '../domain/dates'
import { expenseExpired, taskExpired } from '../domain/retention'
import { db } from './db'

/**
 * Erases finished tasks from earlier days and expenses over a year old from this device.
 * The server does the same to its copy. Rows with a change still waiting to be sent are
 * left until it has gone, so a Save made offline is not lost.
 */
export async function purge(day: string = today()) {
  await db.transaction('rw', db.planner_items, db.transactions, db.transaction_links, db.bill_marks, db.outbox, async () => {
    const waiting = new Set((await db.outbox.toArray()).map(p => p.rowId))
    const tasks = await db.planner_items.filter(i => !waiting.has(i.id) && taskExpired(i, day)).primaryKeys()
    if (tasks.length) await db.planner_items.bulkDelete(tasks)

    const gone = new Set(await db.transactions.filter(t => !waiting.has(t.id) && expenseExpired(t, day)).primaryKeys())
    if (!gone.size) return
    for (const l of await db.transaction_links.filter(l => !!l.out_tx_id && gone.has(l.out_tx_id)).toArray()) {
      // Money that arrived from an erased payment stays marked as your own transfer.
      if (l.in_tx_id && (l.status === 'auto' || l.status === 'confirmed')) await db.transaction_links.update(l.id, { out_tx_id: null })
      else await db.transaction_links.delete(l.id)
    }
    await db.bill_marks.filter(m => !!m.tx_id && gone.has(m.tx_id)).modify({ tx_id: null })
    await db.transactions.bulkDelete([...gone])
  })
}
