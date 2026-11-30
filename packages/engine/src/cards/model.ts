import { createHash } from 'node:crypto'

export const CARD_KINDS = ['qa', 'cloze'] as const
export type CardKind = (typeof CARD_KINDS)[number]
export const GOALS = ['pass', 'good', 'top'] as const
export type Goal = (typeof GOALS)[number]
export const GOAL_PRESETS: Record<Goal, { label: string; cardsPerSlide: number }> = {
  pass: { label: 'pass', cardsPerSlide: 0.5 },
  good: { label: 'good grade', cardsPerSlide: 1 },
  top: { label: 'top grade', cardsPerSlide: 1.8 },
}
export const RECURRING_CARDS = 1

export interface Slots {
  kind: CardKind
  front: string
  back: string
  extra: string
  code?: string
  showSlide?: boolean
}

export interface Card {
  id: string
  own?: true
  slots: Slots
  lecture: { number: number; title: string }
  concept: { id: string; name: string }
  slide: number
  excerpt: string
}

export interface Placement {
  id: string
  lecture: { number: number; title: string }
  concept: { id: string; name: string }
  slide: number
  slideLines: string[]
}

export const CLOZE = /\{\{c(\d+)::(.*?)\}\}/g
export const TAG = /<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s+[\w-]+=(?:"[^"]*"|'[^']*'|[^\s>]+))*\s*\/?>/g
export const blankSlots = (kind: CardKind = 'qa'): Slots => ({
  kind,
  front: '',
  back: '',
  extra: '',
})
export const cardId = (lecture: number, concept: string, kind: CardKind, number: number) =>
  `${two(lecture)}-${concept}-${kind}-${number}`
export const two = (n: number) => String(n).padStart(2, '0')
export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function words(text: string): number {
  const plain = text.replace(CLOZE, '$2').replace(TAG, '').replace(/==/g, '').trim()
  return plain === '' ? 0 : plain.split(/\s+/).length
}

export function slug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
}

export function conceptId(name: string): string {
  const base = slug(name)
  if (base !== '' && !/[\p{S}#%&@*]/u.test(name)) return base
  const key = name.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 6)
  return base === '' ? hash : `${base}-${hash}`
}

export const wordingKey = (text: string) =>
  text
    .replace(CLOZE, '$2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

export const contentWords = (text: string) =>
  text
    .replace(CLOZE, '$2')
    .toLowerCase()
    .match(/\p{L}{4,}/gu) ?? []

export function slideRange(slides: number[]): string {
  const sorted = [...new Set(slides)].sort((a, b) => a - b)
  const runs: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i]! + 1) i++
    runs.push(start === sorted[i]! ? `${start}` : `${start} to ${sorted[i]!}`)
  }
  const list = runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs.at(-1)}` : runs[0]
  return `${sorted.length === 1 ? 'slide' : 'slides'} ${list}`
}

export function htmlToText(html: string): string {
  return html
    .replace(/<\/?(?:mark|sub|sup)>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

export function excerpt(lines: string[], about: string): string {
  const stems = contentWords(about).map((w) => w.slice(0, 5))
  const filled = lines.map((l) => l.trim()).filter((l) => l !== '')
  let best = 0
  let bestScore = -1
  filled.forEach((line, i) => {
    const lower = line.toLowerCase()
    const score = stems.filter((s) => lower.includes(s)).length
    if (score > bestScore) [best, bestScore] = [i, score]
  })
  let quote = filled[best] ?? ''
  if (words(quote) < 6 && filled[best + 1]) quote += ` ${filled[best + 1]}`
  return quote.split(/\s+/).slice(0, 30).join(' ')
}

export function toCard(slots: Slots, place: Placement): Card {
  const { slideLines, ...where } = place
  const tested =
    slots.kind === 'cloze'
      ? [...slots.front.matchAll(CLOZE)].map((m) => m[2] ?? '')
      : [slots.back.replace(/==/g, '')]
  return {
    id: where.id,
    slots,
    lecture: where.lecture,
    concept: where.concept,
    slide: where.slide,
    excerpt: excerpt(slideLines, tested.join(' ')),
  }
}

export function questionAndAnswer(card: Card): { question: string; answer: string } {
  if (card.slots.kind === 'cloze') {
    return {
      question: card.slots.front.replace(CLOZE, '...').trim(),
      answer: [...card.slots.front.matchAll(CLOZE)].map((m) => m[2] ?? '').join(', '),
    }
  }
  return { question: card.slots.front, answer: card.slots.back.replace(/==/g, '') }
}

export type ShownCard = Card & { fields: Record<string, string> }
const html = (text: string) => escapeHtml(text).replace(/&lt;(\/?su[bp])&gt;/g, '<$1>')

export function formatAnswer(text: string): string {
  const m = /==([^=]+)==/.exec(text)
  return m
    ? `${html(text.slice(0, m.index))}<mark>${html(m[1]!)}</mark>${html(text.slice(m.index + m[0].length))}`
    : html(text)
}

export function cardFields(card: Card): Record<string, string> {
  const { slots, lecture, slide } = card
  const image = `<img src="l${two(lecture.number)}-s${two(slide)}.png">`
  const provenance = {
    Lecture: two(lecture.number),
    Topic: escapeHtml(lecture.title),
    Source: `Lecture ${lecture.number}, slide ${slide}`,
    Extra: html(slots.extra),
    Excerpt: escapeHtml(card.excerpt),
    Slide: image,
    Diagram: slots.showSlide ? image : '',
    Key: escapeHtml(card.concept.name),
  }
  return slots.kind === 'cloze'
    ? { Text: html(slots.front), Role: 'cloze', ...provenance }
    : {
        Front: html(slots.front),
        Back: formatAnswer(slots.back),
        Code: escapeHtml(slots.code ?? ''),
        Role: 'qa',
        ...provenance,
      }
}

export const withFields = (card: Card): ShownCard => ({ ...card, fields: cardFields(card) })
