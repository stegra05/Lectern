/** Shared schemas, multimodal exam extraction, semantic dedup, and targeted repair helpers. */

import { z } from 'zod'
import { LIMITS, ROLES, ROLE_SPECS } from '../../../packages/engine/src/cards/roles.ts'
import {
  cosineSimilarity,
  type ImageInput,
  type MeteredLLM,
} from './llm.ts'
import { readPngBase64 } from './prep.ts'
import type { DraftCard, ExportedCard, PreppedCourse, PreppedExam } from './types.ts'
import { checkCard, dedupExactFronts } from './validate.ts'

export const ROLE_GUIDE = [
  'Allowed card roles and exact field rules (plain text only, no Markdown **, no line breaks, no em-dashes):',
  `- front: at most ${LIMITS.frontWords} words, NEVER a yes/no question (except cloze/cloze-list).`,
  `- total answer words across answers[]: at most ${LIMITS.answerWords} words. extra: at most ${LIMITS.extraWords} words (or "").`,
  ...ROLES.filter((r) => r !== 'code' || true).map((role) => {
    const spec = ROLE_SPECS[role]
    return `- ${role} (answers: ${spec.answers[0]}..${spec.answers[1]}, labels: ${spec.labels[0]}..${spec.labels[1]}): ${spec.use}`
  }),
  'Write cards in the EXACT language of the course slides (English for English courses, German for German courses).',
  'Never refer to "the slide", "this lecture", "session N", "the figure above", or an unseen exam scenario.',
].join('\n')

export const CardOutputSchema = z.object({
  concept: z.string(),
  slide: z.number(),
  role: z.enum(ROLES),
  front: z.string(),
  answers: z.array(z.string()),
  labels: z.array(z.string()),
  extra: z.string(),
  code: z.string(),
})

export type RawCardOutput = z.infer<typeof CardOutputSchema>

export interface ExtractedExamQuestion {
  id: string
  paper: string
  number: string
  text: string
  standalone: boolean
  missingMaterial: string
}

const ExamExtractSchema = z.object({
  questions: z.array(
    z.object({
      number: z.string(),
      text: z.string(),
      standalone: z.boolean(),
      missing_material: z.string(),
    }),
  ),
})

/** Multimodal exam paper extraction: inspects text + rendered figure pages and drops non-standalone tasks at birth. */
export async function extractExamQuestions(
  exams: PreppedExam[],
  llm: MeteredLLM,
  model = 'gpt-6-luna',
): Promise<ExtractedExamQuestion[]> {
  const perPaper = await Promise.all(
    exams.map(async (exam) => {
      const text = exam.pages.map((p) => `[page ${p.page}] ${p.text}`).join('\n')
      const visualPages = exam.pages.filter((p) => p.pngPath !== null).slice(0, 6)
      const images: ImageInput[] = await Promise.all(
        visualPages.map(async (p) => ({
          label: `Exam page ${p.page} image:`,
          pngBase64: await readPngBase64(p.pngPath!),
          detail: 'low' as const,
        })),
      )
      const res = await llm.completeJson(
        {
          model,
          tag: `exam-read:${exam.name}`,
          effort: 'low',
          system: [
            'You extract studyable questions from university past exam papers.',
            'Write in the language of the exam paper. Plain text only, no Markdown.',
          ].join('\n'),
          images,
          prompt: [
            `Past exam paper: ${exam.name}`,
            text,
            '',
            'List every exam question (including subparts a, b, c when they test distinct facts).',
            '- number: question number (e.g. "2a", "4").',
            '- text: the complete self-contained question on one line. Include multiple-choice options if present, and any brief formula/schema/data needed to answer it.',
            '- standalone: true if a student studying flashcards without this exam sheet can answer the question unambiguously (definitions, concepts, comparisons, standard course formulas/schemas like the TUM uni schema, named course cases/companies, or short self-contained exercises).',
            '  Set standalone: false ONLY if answering requires an unseen large diagram, unseen case-study handout, unseen complex table/query/schedule that cannot fit in the question, or missing MC options ("which X is NOT..." without options).',
            '- missing_material: empty string "" if standalone is true, otherwise 3-8 words stating what is missing.',
            'Skip cover pages, instructions, grading tables, and blank answer space.',
          ].join('\n'),
        },
        ExamExtractSchema,
      )
      return res.questions
        .filter((q) => q.text.trim().length > 8)
        .map((q) => ({
          paper: exam.name,
          number: q.number.trim(),
          text: q.text.replace(/\s+/g, ' ').trim(),
          standalone: q.standalone,
          missingMaterial: q.missing_material.trim(),
        }))
    }),
  )

  const flat = perPaper.flat()
  return flat.map((q, i) => ({ id: `Q${i + 1}`, ...q }))
}

const RepairSchema = z.object({
  card: CardOutputSchema,
})

/** Validate a batch of draft cards, run at most 1 visual repair pass for failing cards, and dedup exact + semantic clashes. */
export async function gateAndRepairCards(params: {
  drafts: DraftCard[]
  course: PreppedCourse
  lectureTitles: Record<number, string>
  llm: MeteredLLM
  repairModel: string
  embedModel?: string
  semanticDedupThreshold?: number
  maxRepairs?: number
}): Promise<{
  kept: ExportedCard[]
  dropped: { concept: string; role: string; front: string; problems: string[] }[]
  repairedCount: number
  semanticDedupDropped: number
}> {
  const { drafts, course, lectureTitles, llm, repairModel } = params
  const semanticThreshold = params.semanticDedupThreshold ?? 0.92
  const idCounter = new Map<string, number>()

  const accepted: ExportedCard[] = []
  const failed: { raw: DraftCard; problems: string[] }[] = []
  const dropped: { concept: string; role: string; front: string; problems: string[] }[] = []

  for (const raw of drafts) {
    const title = lectureTitles[raw.lecture] ?? course.lectures.find((l) => l.number === raw.lecture)?.titleHint ?? ''
    const checked = checkCard(raw, course, title, idCounter)
    if (checked.ok && checked.exported) {
      accepted.push(checked.exported)
    } else {
      failed.push({ raw, problems: checked.problems })
    }
  }

  // Run at most 1 repair round (parallel, with slide PNG attached!)
  let repairedCount = 0
  const maxRepairs = params.maxRepairs ?? 150
  const toRepair = failed.slice(0, maxRepairs)
  for (const overflow of failed.slice(maxRepairs)) {
    dropped.push({
      concept: overflow.raw.concept,
      role: overflow.raw.role,
      front: overflow.raw.front,
      problems: overflow.problems,
    })
  }

  await Promise.all(
    toRepair.map(async ({ raw, problems }) => {
      const lec = course.lectures.find((l) => l.number === raw.lecture)
      if (!lec) {
        dropped.push({ concept: raw.concept, role: raw.role, front: raw.front, problems })
        return
      }
      const slideIdx = Math.min(Math.max(1, Math.round(raw.slide || 1)), lec.slides.length) - 1
      const slide = lec.slides[slideIdx]!
      const images: ImageInput[] = [
        {
          label: `Slide ${slide.slide} picture:`,
          pngBase64: await readPngBase64(slide.pngPath),
          detail: 'low',
        },
      ]
      try {
        const res = await llm.completeJson(
          {
            model: repairModel,
            tag: `repair:L${lec.number}s${slide.slide}`,
            effort: 'low',
            system: `You repair one university study flashcard so it passes every validation rule while preserving its exact tested fact.\n${ROLE_GUIDE}`,
            images,
            prompt: [
              `Slide ${slide.slide} text: ${slide.text}`,
              `Current card JSON: ${JSON.stringify({
                concept: raw.concept,
                slide: slide.slide,
                role: raw.role,
                front: raw.front,
                answers: raw.answers,
                labels: raw.labels ?? [],
                extra: raw.extra ?? '',
                code: raw.code ?? '',
              })}`,
              `Problems to fix:\n${problems.map((p) => `- ${p}`).join('\n')}`,
              'Return the repaired card. You may change the role if another role fits better (e.g. definition, why, contrast, cloze-list, name-two). Keep the fact accurate and concise.',
            ].join('\n\n'),
          },
          RepairSchema,
        )
        const fixedRaw: DraftCard = {
          ...res.card,
          lecture: raw.lecture,
          slide: slide.slide,
          ...(raw.exam ? { exam: raw.exam } : {}),
        }
        const title = lectureTitles[raw.lecture] ?? lec.titleHint
        const rechecked = checkCard(fixedRaw, course, title, idCounter)
        if (rechecked.ok && rechecked.exported) {
          accepted.push(rechecked.exported)
          repairedCount++
        } else {
          dropped.push({
            concept: fixedRaw.concept,
            role: fixedRaw.role,
            front: fixedRaw.front,
            problems: rechecked.problems,
          })
        }
      } catch {
        dropped.push({ concept: raw.concept, role: raw.role, front: raw.front, problems })
      }
    }),
  )

  // Exact front dedup
  const exact = dedupExactFronts(accepted)
  for (const d of exact.dropped) {
    dropped.push({ concept: d.card.concept, role: d.card.role, front: d.card.front, problems: [d.reason] })
  }

  // Semantic dedup across entire course using embeddings
  let kept = exact.kept
  let semanticDedupDropped = 0
  if (kept.length > 1 && semanticThreshold < 1.0) {
    const vectors = await llm.embed(
      kept.map((c) => `${c.concept}: ${c.question} => ${c.answer}`),
      'dedup-cards',
      params.embedModel,
    )
    // Prioritize exam cards, then richer answers
    const order = kept
      .map((c, idx) => ({ c, idx }))
      .sort(
        (a, b) =>
          (b.c.exam?.papers ?? 0) - (a.c.exam?.papers ?? 0) ||
          a.c.lecture - b.c.lecture ||
          b.c.answer.length - a.c.answer.length,
      )
    const keptIdx: number[] = []
    for (const { c, idx } of order) {
      const vec = vectors[idx]!
      const dupOf = keptIdx.find((k) => cosineSimilarity(vec, vectors[k]!) >= semanticThreshold)
      if (dupOf !== undefined) {
        semanticDedupDropped++
        dropped.push({
          concept: c.concept,
          role: c.role,
          front: c.front,
          problems: [`semantic duplicate of ${kept[dupOf]!.id}`],
        })
      } else {
        keptIdx.push(idx)
      }
    }
    kept = keptIdx
      .map((i) => kept[i]!)
      .sort((a, b) => a.lecture - b.lecture || a.slide - b.slide || a.id.localeCompare(b.id))
  }

  return { kept, dropped, repairedCount, semanticDedupDropped }
}

/** Format compact lecture text outline for prompts. */
export function lectureOutline(
  slides: { slide: number; text: string; lowText: boolean }[],
  maxCharsPerSlide = 220,
): string {
  return slides
    .map(
      (s) =>
        `[s${s.slide}] ${s.text.slice(0, maxCharsPerSlide)}${s.lowText ? ' (visual/low-text)' : ''}`,
    )
    .join('\n')
}

/** Connected-components clustering via union-find over cosine similarity threshold. */
export function clusterByCosine(
  vectors: number[][],
  threshold: number,
  sameGroup?: (i: number, j: number) => boolean,
): number[][] {
  const n = vectors.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)))
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  for (let i = 0; i < n; i++) {
    const vi = vectors[i]!
    for (let j = i + 1; j < n; j++) {
      if (sameGroup && !sameGroup(i, j)) continue
      if (cosineSimilarity(vi, vectors[j]!) >= threshold) union(i, j)
    }
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const r = find(i)
    const list = groups.get(r) ?? []
    list.push(i)
    groups.set(r, list)
  }
  return [...groups.values()]
}

/**
 * Lecture-balanced budget trim: keeps all exam-linked cards first, then trims non-exam cards
 * proportionally from lectures with the highest surplus instead of amputating the last lecture.
 */
export function trimToBudgetBalanced(
  cards: ExportedCard[],
  budget: number,
  slidesByLecture: Map<number, number>,
): ExportedCard[] {
  if (cards.length <= budget) return cards
  const keep = [...cards]
  while (keep.length > budget) {
    const nonExamByLec = new Map<number, number[]>()
    const totalByLec = new Map<number, number>()
    for (let i = 0; i < keep.length; i++) {
      const c = keep[i]!
      totalByLec.set(c.lecture, (totalByLec.get(c.lecture) ?? 0) + 1)
      if (!c.exam) {
        const list = nonExamByLec.get(c.lecture) ?? []
        list.push(i)
        nonExamByLec.set(c.lecture, list)
      }
    }
    if (nonExamByLec.size === 0) {
      // All remaining cards are exam cards: drop lowest-paper card from most crowded lecture
      let dropIdx = keep.length - 1
      let bestScore = Infinity
      for (let i = 0; i < keep.length; i++) {
        const c = keep[i]!
        const score = (c.exam?.papers ?? 0) * 100 - (totalByLec.get(c.lecture) ?? 1)
        if (score < bestScore) {
          bestScore = score
          dropIdx = i
        }
      }
      keep.splice(dropIdx, 1)
      continue
    }
    // Pick lecture with highest cards-per-slide ratio among those with non-exam cards
    let worstLec = -1
    let worstRatio = -1
    for (const [lec, idxs] of nonExamByLec.entries()) {
      if (idxs.length === 0) continue
      const slides = Math.max(1, slidesByLecture.get(lec) ?? 20)
      const ratio = (totalByLec.get(lec) ?? 0) / slides
      if (ratio > worstRatio) {
        worstRatio = ratio
        worstLec = lec
      }
    }
    const idxs = nonExamByLec.get(worstLec)!
    // Drop the shortest/weakest non-exam card from that lecture
    const dropIdx = idxs.reduce((best, cur) =>
      keep[cur]!.answer.length < keep[best]!.answer.length ? cur : best,
    )
    keep.splice(dropIdx, 1)
  }
  return keep.sort((a, b) => a.lecture - b.lecture || a.slide - b.slide || a.id.localeCompare(b.id))
}
