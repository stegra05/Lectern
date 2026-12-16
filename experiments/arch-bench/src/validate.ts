/** Deterministic card normalization, validation, and ExportedCard conversion reusing Lectern rules. */

import {
  cardFields,
  cardId,
  conceptId,
  findClashes,
  htmlToText,
  questionAndAnswer,
  toCard,
} from '../../../packages/engine/src/cards/model.ts'
import { ROLE_SPECS, type Draft, type Role } from '../../../packages/engine/src/cards/roles.ts'
import { fromDraft } from '../../../packages/engine/src/cards/slots.ts'
import {
  leansOnSlides,
  saysNothing,
  validateDraft,
} from '../../../packages/engine/src/cards/validate.ts'
import type { DraftCard, ExportedCard, PreppedCourse } from './types.ts'

export function normalizeDraft(raw: DraftCard, maxSlide: number): Draft {
  const role: Role = raw.role in ROLE_SPECS ? raw.role : 'definition'
  const spec = ROLE_SPECS[role]
  const slide = Math.min(Math.max(1, Math.round(raw.slide || 1)), Math.max(1, maxSlide))
  let answers = (raw.answers ?? []).map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean)
  let labels = (raw.labels ?? []).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  let front = (raw.front ?? '').replace(/\s+/g, ' ').trim()
  const extra = (raw.extra ?? '').replace(/\s+/g, ' ').trim()
  const code = (raw.code ?? '').trim()

  // Auto-fix trivial formatting slips before strict validation so genuine quality differences dominate.
  front = front.replace(/\*\*/g, '')
  answers = answers.map((a) => a.replace(/\*\*/g, ''))
  labels = labels.map((l) => l.replace(/\*\*/g, ''))

  if (spec.markRequired && answers.length === 1 && !/==[^=]+==/.test(answers[0]!)) {
    // Wrap concise answer phrase if model forgot ==term== marks on definition
    answers[0] = `==${answers[0]!}==`
  }
  if (role === 'cloze') {
    answers = []
    labels = []
  }
  if (spec.labels[1] === 0) labels = []

  return {
    concept: (raw.concept || 'Concept').replace(/\s+/g, ' ').trim().slice(0, 80),
    role,
    slide,
    front,
    answers,
    labels,
    extra,
    code,
  }
}

export interface CheckedCard {
  ok: boolean
  draft: Draft
  problems: string[]
  exported?: ExportedCard
}

export function checkCard(
  raw: DraftCard,
  course: PreppedCourse,
  lectureTitle: string,
  idCounter: Map<string, number>,
): CheckedCard {
  const lec = course.lectures.find((l) => l.number === raw.lecture)
  if (!lec) {
    const draft = normalizeDraft(raw, 1)
    return { ok: false, draft, problems: [`unknown lecture ${raw.lecture}`] }
  }
  const draft = normalizeDraft(raw, lec.slides.length)
  const slideNums = lec.slides.map((s) => s.slide)
  let problems = validateDraft(draft, {
    slides: slideNums,
    slideText: (s) => lec.slides[s - 1]?.lines.join('\n'),
    seenAsImage: () => true,
  })
  if (problems.length === 0) {
    problems = [...leansOnSlides(draft), ...saysNothing(draft)]
  }
  if (problems.length > 0) return { ok: false, draft, problems }

  const cid = conceptId(draft.concept)
  const role = draft.role as Role
  const counterKey = `${lec.number}/${cid}/${role}`
  const n = (idCounter.get(counterKey) ?? 0) + 1
  idCounter.set(counterKey, n)
  const id = raw.id ?? cardId(lec.number, cid, role, n)
  const card = toCard(fromDraft(draft), {
    id,
    lecture: { number: lec.number, title: lectureTitle },
    concept: { id: cid, name: draft.concept },
    slide: draft.slide,
    slideLines: lec.slides[draft.slide - 1]?.lines ?? [],
    ...(raw.exam ? { exam: { papers: raw.exam.papers, fromSlides: raw.exam.fromSlides } } : {}),
  })
  const qa = questionAndAnswer(card)
  const exported: ExportedCard = {
    id: card.id,
    role,
    lecture: lec.number,
    concept: draft.concept,
    slide: draft.slide,
    question: qa.question,
    answer: qa.answer,
    extra: draft.extra,
    front: draft.front,
    answers: draft.answers,
    labels: draft.labels,
    code: draft.code,
    ...(raw.exam ? { exam: { papers: raw.exam.papers, fromSlides: raw.exam.fromSlides } } : {}),
  }
  return { ok: true, draft, problems: [], exported }
}

/** Remove exact normalized front clashes, keeping the first occurrence (prioritize exam cards first). */
export function dedupExactFronts(cards: ExportedCard[]): {
  kept: ExportedCard[]
  dropped: { card: ExportedCard; reason: string }[]
} {
  const ordered = [...cards].sort(
    (a, b) => (b.exam?.papers ?? 0) - (a.exam?.papers ?? 0) || a.lecture - b.lecture,
  )
  const kept: ExportedCard[] = []
  const dropped: { card: ExportedCard; reason: string }[] = []
  for (const card of ordered) {
    const clashes = findClashes(
      kept.map((k) => ({ id: k.id, text: k.question })),
      [{ id: card.id, text: card.question }],
    )
    if (clashes.same.length > 0) {
      dropped.push({ card, reason: `asks the same question as ${clashes.same[0]![1]}` })
    } else {
      kept.push(card)
    }
  }
  // Keep original lecture/slide order
  kept.sort((a, b) => a.lecture - b.lecture || a.slide - b.slide || a.id.localeCompare(b.id))
  return { kept, dropped }
}

export function cardPlainFront(card: { question: string }): string {
  return htmlToText(card.question)
}

export { cardFields }
