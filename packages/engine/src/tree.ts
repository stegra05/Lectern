/** Pure lecture tree assembly and validation from slide-reading facts and model grouping. */

import { conceptId, wordingKey } from './cards/model.ts'
import type { Concept, Fact, LeftOut, Topic } from './course.ts'

export const TITLE_CHARS = 32
export const FACTS_PER_CONCEPT = 12

export interface MapOutput {
  title: string
  topics: {
    name: string
    concepts: { name: string; facts: { text: string; slide: number; items: number }[] }[]
  }[]
}

export interface ReadFact {
  concept: string
  text: string
  slide: number
  items: number
}

export interface Grouping {
  title: string
  topics: { name: string; concepts: { name: string; facts: string[] }[] }[]
  repeats: string[]
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export function fromGroups(
  facts: ReadFact[],
  grouping: Grouping,
  idOf: (i: number) => string,
): MapOutput {
  const byId = new Map(facts.map((fact, i) => [idOf(i), fact]))
  const placed = new Set<ReadFact>(grouping.repeats.flatMap((id) => byId.get(id.trim()) ?? []))
  const take = (id: string) => {
    const fact = byId.get(id.trim())
    if (!fact || placed.has(fact)) return []
    placed.add(fact)
    return [{ text: fact.text, slide: fact.slide, items: fact.items }]
  }
  const topics = grouping.topics.map((topic) => ({
    name: topic.name,
    concepts: topic.concepts.map((c) => ({ name: c.name, facts: c.facts.flatMap(take) })),
  }))
  for (const fact of facts.filter((f) => !placed.has(f))) {
    const item = { text: fact.text, slide: fact.slide, items: fact.items }
    const known = topics.flatMap((t) => t.concepts).find((c) => same(c.name, fact.concept))
    if (known) known.facts.push(item)
    else if (topics.length > 0) topics.at(-1)!.concepts.push({ name: fact.concept, facts: [item] })
    else topics.push({ name: fact.concept, concepts: [{ name: fact.concept, facts: [item] }] })
  }
  return { title: grouping.title, topics }
}

export interface MapContext {
  slides: number
  earlier: Map<string, { name: string; lecture: number }>
  fallbackTitle: string
}

export interface Settled {
  title: string
  topics: Topic[]
  leftOut: LeftOut[]
}

const slidesOf = (facts: { slide: number }[]) =>
  [...new Set(facts.map((f) => f.slide))].sort((a, b) => a - b)

export function unusedSlides(topics: Topic[], slides: number): LeftOut[] {
  const used = new Set(topics.flatMap((t) => t.concepts.flatMap((c) => c.slides)))
  return Array.from({ length: slides }, (_, i) => i + 1)
    .filter((slide) => !used.has(slide))
    .map((slide) => ({ slide, reason: 'No testable fact on this slide' }))
}

function shorten(title: string): string {
  if (title.length <= TITLE_CHARS) return title
  const cut = title.slice(0, TITLE_CHARS + 1)
  const space = cut.lastIndexOf(' ')
  return (space > 0 ? cut.slice(0, space) : title.slice(0, TITLE_CHARS)).trim()
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'from',
  'this',
  'are',
  'was',
  'were',
  'has',
  'have',
  'into',
  'not',
  'but',
  'can',
  'all',
  'one',
  'two',
  'its',
  'more',
  'most',
  'than',
  'when',
  'they',
  'their',
  'which',
  'what',
  'does',
  'also',
  'such',
  'other',
  'about',
  'between',
  'through',
  'where',
  'while',
  'being',
  'der',
  'die',
  'das',
  'und',
  'von',
  'mit',
  'ein',
  'eine',
  'auf',
  'ist',
  'sind',
  'nicht',
  'aus',
  'bei',
  'als',
  'oder',
  'zur',
  'zum',
])

const NEGATIONS =
  /\b(?:not|no|never|without|cannot|can['’]t|doesn['’]t|don['’]t|isn['’]t|aren['’]t|nicht|kein|keine|keinen|ohne|nie)\b/gi

const ngrams = (words: string[], n: number): Set<string> => {
  const out = new Set<string>()
  for (let i = 0; i <= words.length - n; i++) out.add(words.slice(i, i + n).join(' '))
  return out
}

const overlapCount = (a: Set<string>, b: Set<string>): number => {
  let count = 0
  for (const x of a) if (b.has(x)) count++
  return count
}

function factProfile(fact: Fact) {
  const tokens = (fact.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) => w.length > 2 && !STOP_WORDS.has(w),
  )
  const nums = (fact.text.match(/\d+(?:[.,]\d+)?%?/g) ?? []).sort().join(',')
  const neg = fact.text.match(NEGATIONS)?.length ?? 0
  return {
    key: wordingKey(fact.text),
    tokens,
    set: new Set(tokens),
    bigrams: ngrams(tokens, 2),
    trigrams: ngrams(tokens, 3),
    nums,
    neg,
  }
}

type Profile = ReturnType<typeof factProfile>

function isNearDuplicate(a: Fact, pa: Profile, b: Fact, pb: Profile): boolean {
  if (pa.nums !== pb.nums || pa.neg !== pb.neg) return false
  if (pa.key !== '' && pa.key === pb.key) return true
  const minTokens = Math.min(pa.tokens.length, pb.tokens.length)
  if (minTokens < 4) return false

  const tokInter = overlapCount(pa.set, pb.set)
  const tokUnion = new Set([...pa.set, ...pb.set]).size
  const tokJac = tokUnion > 0 ? tokInter / tokUnion : 0
  if ((a.items ?? 0) > 0 && (b.items ?? 0) > 0 && tokJac >= 0.88) return true

  const bgInter = overlapCount(pa.bigrams, pb.bigrams)
  const bgDice = (2 * bgInter) / (pa.bigrams.size + pb.bigrams.size || 1)
  const triInter = overlapCount(pa.trigrams, pb.trigrams)
  const triDice = (2 * triInter) / (pa.trigrams.size + pb.trigrams.size || 1)
  const diffA = pa.set.size - tokInter
  const diffB = pb.set.size - tokInter
  if (tokJac >= 0.85 && bgDice >= 0.65 && triDice >= 0.55 && diffA <= 2 && diffB <= 2) return true

  const [small, big] = pa.set.size <= pb.set.size ? [pa.set, pb.set] : [pb.set, pa.set]
  let extraSmall = 0
  for (const w of small) if (!big.has(w)) extraSmall++
  const triMin = triInter / (Math.min(pa.trigrams.size, pb.trigrams.size) || 1)
  return extraSmall === 0 && triMin >= 0.8
}

function mergeFactPair(base: Fact, incoming: Fact): Fact {
  const preferIncoming = incoming.text.trim().length > base.text.trim().length
  const winner = preferIncoming ? incoming : base
  const loser = preferIncoming ? base : incoming
  const winnerIsOffSlideExam = winner.exam?.fromSlides === false
  const loserIsOnSlides = !loser.exam || loser.exam.fromSlides
  const slide =
    winnerIsOffSlideExam && loserIsOnSlides && loser.slide > 0
      ? loser.slide
      : winner.slide > 0
        ? winner.slide
        : loser.slide
  const worth =
    base.worth !== undefined && incoming.worth !== undefined
      ? Math.max(base.worth, incoming.worth)
      : (base.worth ?? incoming.worth)
  const items = Math.max(base.items ?? 0, incoming.items ?? 0)
  const exam =
    base.exam && incoming.exam
      ? {
          question: preferIncoming ? incoming.exam.question : base.exam.question,
          papers: Math.max(base.exam.papers, incoming.exam.papers),
          fromSlides: base.exam.fromSlides || incoming.exam.fromSlides,
        }
      : (base.exam ?? incoming.exam)
  return {
    text: winner.text,
    slide,
    kind: winner.kind,
    ...(items > 0 ? { items } : {}),
    ...(worth !== undefined ? { worth } : {}),
    ...(exam ? { exam } : {}),
  }
}

/** Merges near-identical facts within each concept while preserving slide, worth, and exam metadata. */
export function mergeNearDuplicateFacts(topics: Topic[]): Topic[] {
  return topics.map((topic) => ({
    ...topic,
    concepts: topic.concepts.map((concept) => {
      const merged: { fact: Fact; profile: Profile }[] = []
      for (const fact of concept.facts) {
        const profile = factProfile(fact)
        const hit = merged.find((entry) =>
          isNearDuplicate(entry.fact, entry.profile, fact, profile),
        )
        if (hit) {
          hit.fact = mergeFactPair(hit.fact, fact)
          hit.profile = factProfile(hit.fact)
        } else {
          merged.push({ fact, profile })
        }
      }
      const facts = merged.map((entry) => entry.fact)
      return { ...concept, facts, slides: slidesOf(facts) }
    }),
  }))
}

export function settleMap(out: MapOutput, ctx: MapContext): Settled {
  const exists = (n: number) => Number.isInteger(n) && n >= 1 && n <= ctx.slides
  const title = shorten(out.title.trim() || ctx.fallbackTitle)
  const byId = new Map<string, Concept>()
  const rawTopics: Topic[] = []
  for (const [t, topic] of out.topics.entries()) {
    const concepts: Concept[] = []
    for (const concept of topic.concepts) {
      const name = concept.name.trim()
      if (name === '') continue
      const facts = concept.facts
        .filter((f) => f.text.trim() !== '' && exists(f.slide))
        .map((f) => ({
          text: f.text.trim(),
          slide: f.slide,
          kind: 'definition' as const,
          ...(Number.isInteger(f.items) && f.items > 0 ? { items: f.items } : {}),
        }))
      if (facts.length === 0) continue
      const id = conceptId(name)
      const first = byId.get(id)
      if (first) {
        first.facts = [...first.facts, ...facts]
        first.slides = slidesOf(first.facts)
        continue
      }
      const known = ctx.earlier.get(id)
      const settled: Concept = {
        id,
        name: known?.name ?? name,
        slides: [],
        ...(known ? { since: known.lecture } : {}),
        facts,
      }
      settled.slides = slidesOf(settled.facts)
      byId.set(id, settled)
      concepts.push(settled)
    }
    if (concepts.length > 0)
      rawTopics.push({ name: topic.name.trim() || `Topic ${t + 1}`, concepts })
  }
  const topics = mergeNearDuplicateFacts(rawTopics).map((topic) => ({
    ...topic,
    concepts: topic.concepts.map((concept) => {
      const facts = concept.facts.slice(0, FACTS_PER_CONCEPT)
      return { ...concept, facts, slides: slidesOf(facts) }
    }),
  }))
  return { title, topics, leftOut: unusedSlides(topics, ctx.slides) }
}
