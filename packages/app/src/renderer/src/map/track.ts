/** The course as a winding track: stops in course order along alternating rows ending at In Anki. */

export interface Point {
  x: number
  y: number
}
export interface TrackStop extends Point {
  row: number
  dir: 1 | -1
}
export interface Track {
  stops: TrackStop[]
  flag: TrackStop
  perRow: number
  step: number
  band: string
}
export interface Fit {
  k: number
  centre: Point
  origin: Point
}
export interface Area {
  left: number
  top: number
  right: number
  bottom: number
}
export interface FanDot {
  from: Point
  to: Point
  dot: Point
  r: number
}

const LEFT = 160
const TOP = 190
const WIDTH = 780
const ROW_GAP = 160
const ROOM = { side: 100, above: 50, below: 60 }

const n = (v: number) => String(Math.round(v * 100) / 100)
const round = (v: number) => Math.round(v * 10) / 10

export function layoutTrack(lectures: number): Track {
  const perRow = lectures >= 17 ? 5 : 4
  const step = WIDTH / (perRow - 1)
  const all: TrackStop[] = Array.from({ length: lectures + 1 }, (_, i) => {
    const row = Math.floor(i / perRow)
    const col = i % perRow
    const dir = row % 2 === 0 ? 1 : -1
    return {
      x: dir === 1 ? LEFT + col * step : LEFT + WIDTH - col * step,
      y: TOP + row * ROW_GAP,
      row,
      dir,
    }
  })
  const flag = all[all.length - 1]!
  const stops = all.slice(0, -1)
  return { stops, flag, perRow, step, band: bandPath({ stops, flag }, (p) => p, 1) }
}

export function bandPath(
  track: Pick<Track, 'stops' | 'flag'>,
  map: (p: Point) => Point,
  k: number,
): string {
  const first = map(track.stops[0] ?? track.flag)
  const parts = [`M${n(first.x)},${n(first.y)}`]
  const { flag } = track
  for (let row = 0; row <= flag.row; row++) {
    const dir = row % 2 === 0 ? 1 : -1
    const y = TOP + row * ROW_GAP
    const end = map({ x: row === flag.row ? flag.x : dir === 1 ? LEFT + WIDTH : LEFT, y })
    parts.push(`H${n(end.x)}`)
    if (row < flag.row) {
      const r = (ROW_GAP / 2) * k
      const next = map({ x: dir === 1 ? LEFT + WIDTH : LEFT, y: y + ROW_GAP })
      parts.push(`A${n(r)} ${n(r)} 0 0 ${dir === 1 ? 1 : 0} ${n(next.x)},${n(next.y)}`)
    }
  }
  return parts.join(' ')
}

export const labelWidth = (k: number, step: number) => Math.floor(Math.min(200, k * step - 12))

export function fitTrack(track: Track, area: Area, maxK: number): Fit {
  const points = [...track.stops, track.flag]
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const kx = maxX > minX ? (area.right - area.left - 2 * ROOM.side) / (maxX - minX) : Infinity
  const ky =
    maxY > minY ? (area.bottom - area.top - ROOM.above - ROOM.below) / (maxY - minY) : Infinity
  return {
    k: Math.max(0.2, Math.min(maxK, kx, ky)),
    centre: {
      x: (area.left + area.right) / 2,
      y: (area.top + area.bottom) / 2 + (ROOM.below - ROOM.above) / 2,
    },
    origin: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
  }
}

export function fan(topicCards: number[]): FanDot[] {
  const count = topicCards.length
  if (count === 0) return []
  const spread = count === 1 ? 0 : count <= 3 ? 30 : Math.max(22, 78 / (count - 1))
  const reach = count <= 4 ? 37 : 40
  return topicCards.map((cards, i) => {
    const angle = ((i - (count - 1) / 2) * spread * Math.PI) / 180
    const r = Math.min(6.3, Math.max(3.6, 3.4 + 0.16 * cards))
    const at = (d: number) => ({ x: round(Math.sin(angle) * d), y: round(-Math.cos(angle) * d) })
    return { from: at(24), to: at(reach - r - 1), dot: at(reach), r: round(r) }
  })
}
