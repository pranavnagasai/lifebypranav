import type { Category } from '../data/db'

export type Kind = Category['kind']
export const kindOf = (direction: 'debit' | 'credit'): Kind => (direction === 'debit' ? 'expense' : 'income')
/** Rows with no better group land here, so these two cannot be renamed or deleted. */
export const FALLBACK: Record<Kind, string> = { expense: 'Other', income: 'Other income' }

const D: [Kind, string, string][] = [
  ['expense', 'Food', 'swiggy, zomato, restaurant, cafe, coffee, hotel, food, foods, bakery, biryani, tiffin, dominos, kfc'],
  ['expense', 'Groceries', 'zepto, blinkit, bigbasket, instamart, dmart, grocer, kirana, supermarket, super market, milk'],
  ['expense', 'Petrol', 'petrol, diesel, fuel, filling station, indian oil, indianoil, iocl, bpcl, hpcl, bharat petroleum, hindustan petroleum'],
  ['expense', 'Transit', 'uber, ola, rapido, irctc, metro, fastag, parking, redbus'],
  ['expense', 'Shopping', 'amazon, flipkart, myntra, ajio, meesho, nykaa, decathlon'],
  ['expense', 'Bills', 'electric, power, airtel, jio, vodafone, recharge, broadband, gas, insurance, rent, netflix, spotify'],
  ['expense', 'Health', 'pharmacy, medical, hospital, clinic, apollo, medplus, pharmeasy'],
  ['expense', 'Investments', 'zerodha, binance, groww, mutual fund, coindcx, sip'],
  ['expense', 'Cash', 'atm, cash wdl, atm wdl, cash withdrawal'],
  ['expense', 'Fees', 'chrg, chrgs, charge, gst, penalty, annual fee'],
  ['expense', 'Other', ''],
  ['income', 'Refunds', 'rev.of, reversal, refund, cashback'],
  ['income', 'Salary', 'salary, payroll'],
  ['income', 'Interest', 'interest, int.pd, int pd'],
  ['income', 'Other income', ''],
]
/** Same rows and ids as the server's migration 0002, so a device works before its first sync. */
export const DEFAULT_CATEGORIES: Category[] = D.map(([kind, name, keywords], i) => ({
  id: `00000000-0000-4000-8003-${String(i + 1).padStart(12, '0')}`, kind, name, keywords, sort: i + 1,
}))

export const namesOf = (all: Category[], kind: Kind) => {
  const seen = new Set<string>()
  return all
    .filter(c => c.kind === kind && !c.deleted_at)
    .sort((a, b) => a.sort - b.sort || (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    .filter(c => !seen.has(c.name.toLowerCase()) && seen.add(c.name.toLowerCase()))
}
/** Returns why a name cannot be used, or null. */
export function nameProblem(all: Category[], kind: Kind, name: string, selfId?: string): string | null {
  const n = name.trim().toLowerCase()
  if (!n) return 'Enter a name.'
  return all.some(c => c.kind === kind && !c.deleted_at && c.id !== selfId && c.name.toLowerCase() === n) ? 'You already have a group with this name.' : null
}

/** The group whose words appear in a name, the same way the server sorts statement rows. */
export function categoryFor(text: string, all: Category[], kind: Kind): string {
  const t = text.toLowerCase()
  const hit = namesOf(all, kind).find(c => c.keywords.toLowerCase().split(',').map(w => w.trim()).filter(Boolean)
    .some(w => (w.length < 5 ? new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(t) : t.includes(w))))
  return hit?.name ?? FALLBACK[kind]
}
