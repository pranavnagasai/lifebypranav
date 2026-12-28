'use client'
import { useEffect, useRef, useSyncExternalStore } from 'react'

/** What the one "+" button does right now. The screen on show says. */
type Add = { label: string; run: () => void }
let current: Add | null = null
const subs = new Set<() => void>()
const set = (a: Add | null) => { current = a; subs.forEach(f => f()) }

export function useAddAction(enabled: boolean, label: string, run: () => void) {
  const latest = useRef(run)
  useEffect(() => { latest.current = run })
  useEffect(() => {
    if (!enabled) return
    const mine = { label, run: () => latest.current() }
    set(mine)
    return () => { if (current === mine) set(null) }
  }, [enabled, label])
}
export const useCurrentAdd = () => useSyncExternalStore(f => (subs.add(f), () => void subs.delete(f)), () => current, () => null)
