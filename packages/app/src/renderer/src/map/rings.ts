/** A lecture as rings: centre title, inner topic pills, outer concept dots. */

export const INNER = 135
export const OUTER = 225
const GAP = 0.4
export const PILL_H = 28
export const PILL_MAX = 200
export const LABEL_MAX = 210
export const LABEL_MIN = 72
const LABEL_GAP = 7
const LABEL_ABOVE = 12
const LABEL_BELOW = 19
const TITLE_MAX = 136
const NUDGES = [0, -7, 7, -14, 14, -21, 21, -28, 28, -35, 35]
const PILL_MIN = 76
const MIN_K = 0.65

export type Measure = (text: string, weight: 400 | 600) => number
export interface Point {
  x: number
  y: number
}
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}
export interface RingsInput {
  title: string
  topics: { name: string; concepts: { id: string; name: string }[] }[]
  cards: { concept: { id: string } }[]
}
export interface RingTopic {
  name: string
  angle: number
  spread: number
  width: number
}
export interface RingConcept {
  id: string
  name: string
  topic: number
  angle: number
  r: number
  cards: number
  side: 1 | -1
  width: number
  widthSelected: number
}
export interface Rings {
  topics: RingTopic[]
  concepts: RingConcept[]
  title: string[]
  disc: number
}
export interface Frame {
  centre: Point
  k: number
  bounds: Box
  neighbours: Box[]
}
export interface PlacedTopic {
  name: string
  x: number
  y: number
  width: number
}
export interface PlacedConcept {
  id: string
  x: number
  y: number
  label?: { base: number; width: number }
}
export interface Placed {
  inner: number
  outer: number
  topics: PlacedTopic[]
  concepts: PlacedConcept[]
  neighbours: boolean[]
}

export const dotRadius = (cards: number) =>
  Math.round(Math.min(8, Math.max(3.5, 2.7 + 0.4 * cards)) * 10) / 10
export const baseline = (angle: number) => -3 + 14.3 * Math.sin(angle)
const norm = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
export const overlaps = (a: Box, b: Box) => overlap(a, b) > 0
const inside = (a: Box, b: Box) =>
  a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom
const reach = (b: Box) => Math.hypot(Math.max(b.left, 0, -b.right), Math.max(b.top, 0, -b.bottom))
const pillAt = (x: number, y: number, width: number): Box => ({
  left: x - width / 2,
  right: x + width / 2,
  top: y - PILL_H / 2,
  bottom: y + PILL_H / 2,
})
const shift = (b: Box, p: Point): Box => ({
  left: b.left + p.x,
  right: b.right + p.x,
  top: b.top + p.y,
  bottom: b.bottom + p.y,
})
const grow = (b: Box, by: number): Box => ({
  left: b.left - by,
  right: b.right + by,
  top: b.top - by,
  bottom: b.bottom + by,
})

export function wrapTitle(title: string, measure: Measure): { lines: string[]; disc: number } {
  const wide = (text: string) => (measure(text, 600) * 14) / 13
  const lines: string[] = []
  let line = ''
  for (const word of title.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word
    if (line && wide(next) > TITLE_MAX) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  if (lines.length > 2) lines.splice(1, lines.length - 1, lines.slice(1).join(' '))
  lines.forEach((text, i) => {
    if (wide(text) <= TITLE_MAX) return
    let cut = text
    while (cut.length > 1 && wide(`${cut}…`) > TITLE_MAX) cut = cut.slice(0, -1)
    lines[i] = `${cut.trimEnd()}…`
  })
  const widest = Math.max(0, ...lines.map(wide))
  return { lines, disc: lines.length > 1 ? 72 : Math.max(58, Math.min(80, widest / 2 + 10)) }
}

export function layoutRings(lecture: RingsInput, measure: Measure): Rings {
  const counts = new Map<string, number>()
  for (const card of lecture.cards)
    counts.set(card.concept.id, (counts.get(card.concept.id) ?? 0) + 1)
  const { lines, disc } = wrapTitle(lecture.title, measure)
  const pills = lecture.topics.map((t) => Math.min(PILL_MAX, measure(t.name, 600) + 26))
  const widths = lecture.topics.map((t) =>
    t.concepts.map((c) => ({ regular: measure(c.name, 400), selected: measure(c.name, 600) })),
  )

  let best: Rings | null = null
  let bestCost = Infinity
  for (let deg = -180; deg < 180; deg += 3) {
    const rings = shape(lecture, counts, pills, widths, (deg * Math.PI) / 180, lines, disc)
    const first = rings.topics[0]
    const lean = first ? Math.abs(norm(first.angle + (70 * Math.PI) / 180)) : 0
    const pillWidths = placePills(rings, 1).widths
    const cut = rings.topics.reduce((sum, t, i) => sum + t.width - pillWidths[i]!, 0)
    const cost = crowding(rings) + cut * 40 + lean * 60
    if (cost < bestCost) {
      bestCost = cost
      best = rings
    }
  }
  return best ?? { topics: [], concepts: [], title: lines, disc }
}

function shape(
  lecture: RingsInput,
  counts: Map<string, number>,
  pills: number[],
  widths: { regular: number; selected: number }[][],
  rotation: number,
  title: string[],
  disc: number,
): Rings {
  const slots = lecture.topics.map((t) => Math.max(1, t.concepts.length))
  const unit = (2 * Math.PI) / (slots.reduce((a, b) => a + b, 0) + GAP * lecture.topics.length)
  const gap = GAP * unit
  const topics: RingTopic[] = []
  const concepts: RingConcept[] = []
  let start = rotation + gap / 2
  lecture.topics.forEach((topic, t) => {
    topics.push({
      name: topic.name,
      angle: start + (slots[t]! * unit) / 2,
      spread: (slots[t]! * unit + gap) / 2,
      width: pills[t]!,
    })
    topic.concepts.forEach((c, i) => {
      const a = start + (i + 0.5) * unit
      const cards = counts.get(c.id) ?? 0
      concepts.push({
        id: c.id,
        name: c.name,
        topic: t,
        angle: a,
        r: dotRadius(cards),
        cards,
        side: Math.cos(a) >= 0 ? 1 : -1,
        width: widths[t]![i]!.regular,
        widthSelected: widths[t]![i]!.selected,
      })
    })
    start += slots[t]! * unit + gap
  })
  return { topics, concepts, title, disc }
}

export function labelBox(c: RingConcept, base: number, width: number): Box {
  const near = c.r + LABEL_GAP
  return {
    left: c.side === 1 ? near : -near - width,
    right: c.side === 1 ? near + width : -near,
    top: base - LABEL_ABOVE,
    bottom: base + LABEL_BELOW,
  }
}

function crowding(rings: Rings): number {
  const boxes = [
    ...rings.concepts.map((c) =>
      shift(labelBox(c, baseline(c.angle), Math.min(c.width, LABEL_MAX)), {
        x: OUTER * Math.cos(c.angle),
        y: OUTER * Math.sin(c.angle),
      }),
    ),
    ...rings.topics.map((t) =>
      pillAt(INNER * Math.cos(t.angle), INNER * Math.sin(t.angle), t.width),
    ),
    { left: -rings.disc, right: rings.disc, top: -rings.disc, bottom: rings.disc },
  ]
  let sum = 0
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) sum += overlap(boxes[i]!, boxes[j]!)
  return sum
}

export function plateBox(c: RingConcept, base: number, width: number, selected: boolean): Box {
  const label = labelBox(c, base, width)
  if (!selected) return grow(label, 2)
  return {
    left: c.side === 1 ? -c.r - 6 : label.left - 12,
    right: c.side === 1 ? label.right + 12 : c.r + 6,
    top: Math.min(base - 17, -c.r - 6),
    bottom: Math.max(base + 27.3, c.r + 6),
  }
}

export function placeRings(
  rings: Rings,
  frame: Frame,
  selection: { concept?: string; topic?: number } = {},
): Placed {
  const { centre, k, bounds } = frame
  const outer = OUTER * k
  const toScreen = (angle: number, radius: number): Point => ({
    x: centre.x + radius * Math.cos(angle),
    y: centre.y + radius * Math.sin(angle),
  })
  const { inner, angles, widths } = placePills(rings, k)
  const topics = rings.topics.map((t, i) => ({
    name: t.name,
    width: widths[i]!,
    ...toScreen(angles[i]!, inner),
  }))
  const dots = rings.concepts.map((c) => toScreen(c.angle, outer))
  const blocked: Box[] = [
    ...topics.map((t) => grow(pillAt(t.x, t.y, t.width), 2)),
    grow(pillAt(centre.x, centre.y, 2 * rings.disc), rings.disc - PILL_H / 2),
  ]
  const dotBoxes = dots.map((p, i) => {
    const r = rings.concepts[i]!.r + 2
    return { left: p.x - r, right: p.x + r, top: p.y - r, bottom: p.y + r }
  })

  const labels = new Map<string, { base: number; width: number }>()
  const taken: Box[] = []
  const forced = (c: RingConcept) => c.id === selection.concept || c.topic === selection.topic
  const tryLabel = (i: number, also: Box[], strict = true) => {
    const c = rings.concepts[i]!
    const p = dots[i]!
    const selected = c.id === selection.concept
    const text = Math.min(selected ? c.widthSelected : c.width, LABEL_MAX)
    const near = c.r + LABEL_GAP + (selected ? 12 : 2)
    const room = c.side === 1 ? bounds.right - (p.x + near) : p.x - near - bounds.left
    const width = Math.max(Math.min(text, room), strict ? 0 : Math.min(text, LABEL_MIN))
    if (width < Math.min(text, LABEL_MIN)) return false
    const b0 = baseline(c.angle)
    const nudges = strict ? NUDGES : [...NUDGES, -42, 42, -49, 49, -56, 56, 0]
    for (const [n, nudge] of nudges.entries()) {
      const last = !strict && n === nudges.length - 1
      const base = b0 + nudge
      const box = shift(plateBox(c, base, width, selected), p)
      if (strict && !inside(box, bounds)) continue
      const clash =
        blocked.some((b) => overlaps(box, b)) ||
        dotBoxes.some((b, j) => j !== i && overlaps(box, b)) ||
        taken.some((b) => overlaps(box, b)) ||
        also.some((b) => overlaps(box, b))
      if (clash && !last) continue
      labels.set(c.id, { base, width })
      taken.push(box)
      return true
    }
    return false
  }

  const order = rings.concepts.map((_, i) => i)
  for (const i of order.filter((i) => forced(rings.concepts[i]!))) tryLabel(i, [])
  const chosen = rings.concepts.findIndex((c) => c.id === selection.concept)
  if (chosen >= 0 && !labels.has(selection.concept!)) tryLabel(chosen, [], false)

  const neighbours = frame.neighbours.map(
    (n) => ![...blocked, ...dotBoxes, ...taken].some((b) => overlaps(n, b)),
  )
  const kept = frame.neighbours.filter((_, i) => neighbours[i])
  for (const i of order
    .filter((i) => !forced(rings.concepts[i]!))
    .sort((a, b) => rings.concepts[b]!.cards - rings.concepts[a]!.cards || a - b)) {
    tryLabel(i, kept)
  }
  return {
    inner,
    outer,
    topics,
    concepts: rings.concepts.map((c, i) => ({ id: c.id, ...dots[i]!, label: labels.get(c.id) })),
    neighbours,
  }
}

function pillRoom(angle: number, radius: number, outer: number, disc: number): number {
  const px = Math.abs(radius * Math.cos(angle))
  const py = Math.abs(radius * Math.sin(angle))
  const out = 2 * (Math.sqrt(Math.max(0, (outer - 12) ** 2 - (py + PILL_H / 2) ** 2)) - px)
  const clear = disc + 8
  const low = Math.max(0, py - PILL_H / 2)
  const into = low < clear ? 2 * (px - Math.sqrt(clear * clear - low * low)) : Infinity
  return Math.min(out, into)
}

export function placePills(
  rings: Rings,
  k: number,
): { inner: number; angles: number[]; widths: number[] } {
  const outer = OUTER * k
  const limit = Math.max(INNER * k, outer - 30)
  const base = rings.topics.map((t) => t.angle)
  const fitWidths = (angles: number[], radius: number) =>
    rings.topics.map((t, i) =>
      Math.max(PILL_MIN, Math.min(t.width, pillRoom(angles[i]!, radius, outer, rings.disc))),
    )

  let best: { inner: number; angles: number[]; widths: number[]; score: number } | null = null
  for (
    let radius = Math.min(limit, rings.disc + 8 + PILL_H / 2);
    radius <= limit + 0.01;
    radius += 4
  ) {
    let widths = fitWidths(base, radius)
    const angles = relax(rings, base, radius, widths)
    widths = fitWidths(angles, radius)
    const boxes = widths.map((w, i) =>
      pillAt(radius * Math.cos(angles[i]!), radius * Math.sin(angles[i]!), w),
    )
    const clean = boxes.every(
      (b, i) =>
        reach(b) >= rings.disc + 8 &&
        widths[i]! <= pillRoom(angles[i]!, radius, outer, rings.disc) + 0.5 &&
        boxes.every((o, j) => j <= i || !overlaps(b, o)),
    )
    const score =
      (clean ? 0 : -1e6) +
      widths.reduce((sum, w) => sum + w, 0) -
      Math.abs(radius - INNER * k) * 0.05
    if (!best || score > best.score) best = { inner: radius, angles, widths, score }
  }
  const { inner, angles, widths } = best!
  return { inner, angles, widths }
}

function relax(rings: Rings, base: number[], radius: number, widths: number[]): number[] {
  const angles = [...base]
  if (angles.length < 2) return angles
  const box = (i: number) =>
    pillAt(radius * Math.cos(angles[i]!), radius * Math.sin(angles[i]!), widths[i]!)
  for (let round = 0; round < 150; round++) {
    let moved = false
    for (let i = 0; i < angles.length; i++) {
      const j = (i + 1) % angles.length
      if (!overlaps(box(i), box(j))) continue
      moved = true
      angles[i] = Math.max(base[i]! - rings.topics[i]!.spread, angles[i]! - 0.01)
      angles[j] = Math.min(base[j]! + rings.topics[j]!.spread, angles[j]! + 0.01)
    }
    if (!moved) break
  }
  return angles
}

export function fitRings(rings: Rings, centre: Point, bounds: Box, maxK: number): number {
  const longest = Math.min(LABEL_MAX, Math.max(LABEL_MIN, ...rings.concepts.map((c) => c.width)))
  const beside = Math.min(longest, 130) + LABEL_GAP + 10
  const halfW = Math.min(centre.x - bounds.left, bounds.right - centre.x)
  const halfH = Math.min(centre.y - bounds.top, bounds.bottom - centre.y)
  return Math.max(MIN_K, Math.min(maxK, (halfW - beside) / OUTER, (halfH - 34) / OUTER))
}
