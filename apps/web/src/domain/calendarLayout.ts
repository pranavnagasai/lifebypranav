import { toMin } from './dates'

export type Block<T> = { item: T; start: number; end: number; col: number; cols: number }

/** Overlapping items share the width: each takes the first free column in its cluster. */
export function layoutDay<T extends { scheduled_time?: string | null; duration_min?: number | null }>(items: T[], minMinutes = 28): Block<T>[] {
  const blocks = items
    .filter(i => i.scheduled_time)
    .map(item => {
      const start = toMin(item.scheduled_time!)
      return { item, start, end: Math.min(1440, start + (item.duration_min ?? 60)), col: 0, cols: 1 }
    })
    .sort((a, b) => a.start - b.start || b.end - a.end)
  // Short blocks are drawn taller than they last, so overlap uses the drawn height.
  const shown = (b: Block<T>) => Math.max(b.end, b.start + minMinutes)
  let cluster: Block<T>[] = [], colEnds: number[] = [], clusterEnd = -1
  const close = () => cluster.forEach(b => (b.cols = colEnds.length))
  for (const b of blocks) {
    if (b.start >= clusterEnd) {
      close()
      cluster = []
      colEnds = []
      clusterEnd = -1
    }
    let col = colEnds.findIndex(e => e <= b.start)
    if (col < 0) col = colEnds.length
    colEnds[col] = shown(b)
    b.col = col
    cluster.push(b)
    clusterEnd = Math.max(clusterEnd, shown(b))
  }
  close()
  return blocks
}
