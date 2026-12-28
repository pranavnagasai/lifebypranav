export type Slice = { label: string; value: number; color: string }
export const REST = 'Everything else'

/**
 * The biggest groups as pie slices, the small ones folded into one.
 * The theme is black and white, so shade follows size: the biggest is the strongest.
 * Every slice is also written out beside the ring, so nothing depends on telling greys apart.
 */
export function categorySlices(groups: readonly (readonly [string, number])[], max = 4): Slice[] {
  const sorted = [...groups].filter(g => g[1] > 0).sort((a, b) => b[1] - a[1])
  // Folding a single group would only hide its name.
  const shown = sorted.length > max + 1 ? sorted.slice(0, max) : sorted
  const out = shown.map(([label, value], i) => ({ label, value, color: `var(--color-chart-${i + 1})` }))
  const rest = sorted.slice(shown.length).reduce((n, g) => n + g[1], 0)
  return rest ? [...out, { label: REST, value: rest, color: 'var(--color-chart-other)' }] : out
}
export const percent = (part: number, whole: number) => {
  if (!whole) return '0%'
  const p = (part / whole) * 100
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`
}
