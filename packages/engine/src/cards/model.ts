/** Card model, text helpers, field HTML builder, plain-text Q&A view and clash detection. */

import { createHash } from 'node:crypto'
import { ROLE_SPECS, type Role } from './roles.ts'
import { gapSentence, keyAt, type Slots } from './slots.ts'

export const CLOZE = /\{\{c(\d+)::(.*?)\}\}/g
export const TAG = /<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s+[\w-]+=(?:"[^"]*"|'[^']*'|[^\s>]+))*\s*\/?>/g

export interface Card {
  id: string
  own?: true
  slots: Slots
  lecture: { number: number; title: string }
  concept: { id: string; name: string }
  slide: number
  excerpt: string
  exam?: { papers: number; fromSlides: boolean }
}

export interface Placement {
  id: string
  lecture: { number: number; title: string }
  concept: { id: string; name: string }
  slide: number
  slideLines: string[]
  exam?: { papers: number; fromSlides: boolean }
}

export type ShownCard = Card & { fields: Record<string, string> }

export interface Wording {
  id: string
  text: string
}

export interface Clashes {
  same: [string, string][]
}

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

/** Slug plus a short hash when symbols carry meaning (C++, C#, p < 0.05) or slug is empty. */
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

export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const two = (n: number) => String(n).padStart(2, '0')

export function slideRange(slides: number[]): string {
  const sorted = [...new Set(slides)].sort((a, b) => a - b)
  const runs: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i]! + 1) i++
    const end = sorted[i]!
    runs.push(start === end ? `${start}` : `${start} to ${end}`)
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

export const cardId = (lecture: number, conceptId: string, role: Role, n: number): string =>
  `${two(lecture)}-${conceptId}-${role}-${n}`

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
  const { slideLines, exam, ...where } = place
  const tested = slots.role === 'cloze' ? slots.hidden : slots.answers.map((a) => a.text)
  return {
    id: where.id,
    slots,
    lecture: where.lecture,
    concept: where.concept,
    slide: where.slide,
    excerpt: exam?.fromSlides === false ? '' : excerpt(slideLines, tested.join(' ')),
    ...(exam ? { exam } : {}),
  }
}

const html = (text: string) => escapeHtml(text).replace(/&lt;(\/?su[bp])&gt;/g, '<$1>')

function marked({ text, key }: Slots['answers'][number]): string {
  const at = keyAt(text, key)
  if (at < 0) return html(text)
  return `${html(text.slice(0, at))}<mark>${html(key)}</mark>${html(text.slice(at + key.length))}`
}

function backHtml({ role, answers }: Slots): string {
  const spec = ROLE_SPECS[role]
  if (spec.back === 'steps' && answers.length === 1) return marked(answers[0]!)
  switch (spec.back) {
    case 'sentence':
      return marked(answers[0]!)
    case 'term':
      return `<mark>${html(answers[0]!.text.replace(/\.$/, '').trim())}</mark>`
    case 'steps':
    case 'list': {
      const item = (a: Slots['answers'][number]) =>
        spec.markWhole && a.key === '' ? `<mark>${html(a.text)}</mark>` : marked(a)
      return `<ul>${answers.map((a) => `<li>${item(a)}</li>`).join('')}</ul>`
    }
    case 'formula':
      return `\\[ ${escapeHtml(answers[0]!.text)} \\] ${marked(answers[1]!)}`
    case 'none':
      return ''
  }
}

export interface FieldOptions {
  hasExams?: boolean
}

export function cardFields(card: Card, options: FieldOptions = {}): Record<string, string> {
  const { slots, lecture, slide, exam } = card
  const image = `<img src="l${two(lecture.number)}-s${two(slide)}.png">`
  const provenance = {
    Lecture: two(lecture.number),
    Topic: escapeHtml(lecture.title),
    Source: !exam
      ? `Lecture ${lecture.number}, slide ${slide}`
      : exam.fromSlides
        ? `Lecture ${lecture.number}, slide ${slide}; past exams`
        : 'Past exams; the answer is not on the slides',
    Asked: exam ? `${exam.papers}x` : '',
    Part: exam ? (exam.fromSlides ? '' : 'not on slides') : options.hasExams ? 'core' : '',
    Extra: html(slots.extra),
    Excerpt: escapeHtml(card.excerpt),
    Slide: exam?.fromSlides === false ? '' : image,
    Diagram: slots.role === 'diagram' ? image : '',
    Key: escapeHtml(card.concept.name),
  }
  if (ROLE_SPECS[slots.role].note === 'cloze') {
    const Text =
      slots.role === 'cloze'
        ? html(gapSentence(slots.front, slots.hidden, slots.at))
        : `${html(slots.front)}<ul>${slots.answers.map((a, i) => `<li>{{c${i + 1}::${marked(a)}}}</li>`).join('')}</ul>`
    return { Text, Role: slots.role, Typed: '', ...provenance }
  }
  const given = slots.labels.map((l) => `<span>${html(l)}</span>`).join('')
  return {
    Front: html(slots.front),
    Back: backHtml(slots),
    Role: slots.role,
    Slots: slots.role === 'chain' ? given + '<span></span>'.repeat(slots.answers.length) : given,
    Code: escapeHtml(slots.code),
    Typed: '',
    ...provenance,
  }
}

export const withFields = (card: Card, options?: FieldOptions): ShownCard => ({
  ...card,
  fields: cardFields(card, options),
})

export function questionAndAnswer(card: Card): { question: string; answer: string } {
  const f = cardFields(card)
  if (f.Text !== undefined) {
    const hidden = [...f.Text.matchAll(CLOZE)].map((m) => htmlToText(m[2]!))
    return { question: htmlToText(f.Text.replace(CLOZE, '[...]')), answer: hidden.join('; ') }
  }
  const items = [...f.Back!.matchAll(/<li>(.*?)<\/li>/g)].map((m) => htmlToText(m[1]!))
  const labels = [...f.Slots!.matchAll(/<span>(.+?)<\/span>/g)].map((m) => htmlToText(m[1]!))
  const answer =
    items.length === 0
      ? htmlToText(f.Back!)
      : items
          .map((item, i) =>
            f.Role === 'contrast' || f.Role === 'code' ? `${labels[i]}: ${item}` : item,
          )
          .join('; ')
  return { question: htmlToText(f.Front!), answer }
}

/** Compares questions by their words in order; existing cards never clash with themselves. */
export function findClashes(existing: Wording[], fresh: Wording[]): Clashes {
  const same: Clashes['same'] = []
  const before = new Map<string, string>()
  for (const card of existing) before.set(wordingKey(card.text), card.id)
  for (const card of fresh) {
    const twin = before.get(wordingKey(card.text))
    if (twin) same.push([card.id, twin])
    else before.set(wordingKey(card.text), card.id)
  }
  return { same }
}
