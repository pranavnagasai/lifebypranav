import type { Tx, TxLink } from '../data/db'

/** Rule: everything that goes out is spending, except a move between your own accounts
 *  that is proven or confirmed, and cash already counted when it left the ATM. */
export const activeLink = (l: TxLink) => l.status === 'auto' || l.status === 'confirmed'
export function transferIds(links: TxLink[]): Set<string> {
  const s = new Set<string>()
  for (const l of links) if (activeLink(l)) [l.out_tx_id, l.in_tx_id].forEach(id => id && s.add(id))
  return s
}
/** Earnings leave out refunds and money arriving from your own accounts. */
export const isEarning = (t: Tx, transfers: Set<string>) => t.direction === 'credit' && t.flow === 'income' && !transfers.has(t.id)
export const isSpend = (t: Tx, transfers: Set<string>) => t.direction === 'debit' && t.flow === 'expense' && !transfers.has(t.id)
