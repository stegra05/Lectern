/**
 * Architecture B: 2-Pass Concept Evidence Dossier Synthesis.
 *
 * Pass 1: Build a lightweight Course Evidence Index (concept -> slide ranges + standalone exam questions mapped to concepts).
 * Code:   Allocate exact card count k per concept across the whole course to hit the student's goal budget.
 * Pass 2: One high-intelligence Concept Synthesis call per concept seeing ALL its slide PNGs + text + linked past exam Qs -> k final cards.
 * Gate:   Deterministic validator + <=1 visual repair + embedding dedup. Zero decision-model calls.
 */

import { z } from 'zod'
import { conceptId } from '../../../../packages/engine/src/cards/model.ts'
import { cosineSimilarity, type ImageInput, type MeteredLLM } from '../llm.ts'
import { readPngBase64 } from '../prep.ts'
import {
  CardOutputSchema,
  clusterByCosine,
  extractExamQuestions,
  gateAndRepairCards,
  ROLE_GUIDE,
  trimToBudgetBalanced,
  type ExtractedExamQuestion,
} from '../shared.ts'
import {
  GOAL_DENSITY,
  type ArchResult,
  type DraftCard,
  type Goal,
  type PreppedCourse,
} from '../types.ts'

export interface ArchBConfig {
  indexModel?: string
  mapModel?: string
  writerModel?: string
  examModel?: string
  repairModel?: string
  embedModel?: string
  writerEffort?: 'none' | 'low' | 'medium'
  semanticDedupThreshold?: number
  maxPngsPerConcept?: number
}

const LectureIndexSchema = z.object({
  title: z.string(),
  skip_slides: z.array(z.object({ slide: z.number(), reason: z.string() })),
  concepts: z.array(
    z.object({
      name: z.string(),
      slides: z.array(z.number()),
      importance: z.number(),
      summary: z.string(),
    }),
  ),
})

const ExamFamilyMatchSchema = z.object({
  assignments: z.array(
    z.object({
      family_id: z.string(),
      concept_id: z.string(),
      lecture: z.number(),
      new_concept_name: z.string(),
      off_slide: z.boolean(),
    }),
  ),
})

const DossierCardsSchema = z.object({
  cards: z.array(
    CardOutputSchema.extend({
      is_exam_card: z.boolean(),
      from_slides: z.boolean(),
    }),
  ),
})

interface ConceptNode {
  id: string
  lecture: number
  name: string
  slides: number[]
  importance: number
  summary: string
  examQuestions: { question: string; papers: number; offSlide: boolean }[]
  targetCards: number
}

export async function runArchB(
  course: PreppedCourse,
  goal: Goal,
  llm: MeteredLLM,
  rawConfig: ArchBConfig = {},
): Promise<ArchResult> {
  const config = {
    indexModel: rawConfig.indexModel ?? 'gpt-6-luna',
    mapModel: rawConfig.mapModel ?? 'gpt-6.1-terra',
    writerModel: rawConfig.writerModel ?? 'gpt-6.1-terra',
    examModel: rawConfig.examModel ?? rawConfig.indexModel ?? 'gpt-6-luna',
    repairModel: rawConfig.repairModel ?? rawConfig.indexModel ?? 'gpt-6-luna',
    embedModel: rawConfig.embedModel,
    writerEffort: rawConfig.writerEffort ?? ('low' as const),
    semanticDedupThreshold: rawConfig.semanticDedupThreshold ?? 0.89,
    maxPngsPerConcept: rawConfig.maxPngsPerConcept ?? 10,
  }

  const langHint =
    course.language === 'de'
      ? 'German (keep English technical terms where the slides use them)'
      : 'English'

  // === PASS 1A + 1B in parallel: Lecture Concept Index + Multimodal Exam Extraction ===
  const examPromise: Promise<ExtractedExamQuestion[]> =
    course.exams.length > 0
      ? extractExamQuestions(course.exams, llm, config.examModel)
      : Promise.resolve([])

  const lectureTitles: Record<number, string> = {}
  const skippedSlides: { lecture: number; slide: number; reason: string }[] = []

  const indexedLectures = await Promise.all(
    course.lectures.map(async (lec) => {
      // Chunk lectures into <=28 slides so every single slide PNG can be attached at detail='low'
      const chunks: typeof lec.slides[] = []
      const CHUNK = 28
      for (let i = 0; i < lec.slides.length; i += CHUNK) {
        chunks.push(lec.slides.slice(i, i + CHUNK))
      }

      const chunkResults = await Promise.all(
        chunks.map(async (chunk, cIdx) => {
          const textBlock = chunk
            .map((s) => `[Slide ${s.slide}] ${s.text || '(visual/low-text slide)'}`)
            .join('\n')
          // Attach ALL slide PNGs in this chunk at detail='low' (~85 tok/img = $0.003/course!) so no diagram/chart slide is ever missed
          const images: ImageInput[] = await Promise.all(
            chunk.map(async (s) => ({
              label: `Slide ${s.slide}:`,
              pngBase64: await readPngBase64(s.pngPath),
              detail: 'low' as const,
            })),
          )
          const res = await llm.completeJson(
            {
              model: config.indexModel,
              tag: `b-p1-index:L${lec.number}c${cIdx}`,
              effort: 'low',
              system: [
                'You partition a university lecture into clean, coherent study concepts and map every content slide (including chart/figure/diagram slides!) to its concept(s).',
                `Write in ${langHint}. Plain text only.`,
              ].join('\n'),
              images,
              prompt: [
                `Lecture ${lec.number} (${lec.titleHint}), slides ${chunk[0]!.slide}..${chunk.at(-1)!.slide}:`,
                textBlock,
                '',
                'Group every teachable slide (text AND visual charts/diagrams/frameworks/tables!) into coherent concepts (each concept typically spans 1 to 6 slides).',
                '- title: concise lecture title (<=36 chars, no lecture number).',
                '- skip_slides: ONLY pure title, agenda, logistics, grading, reading list, blank, or purely decorative photo slides with no chart/data/framework.',
                '- NEVER skip a slide that contains a chart, graph, diagram, matrix, formula, table, or named case/example!',
                '- concepts: name (<=6 words, matching slide terminology), slides[] (exact slide numbers in this chunk), importance (3=core framework/formula/exam pillar, 2=standard concept, 1=secondary example/background), summary (1 short line naming the key points and visual takeaways taught).',
                'Every non-skipped slide MUST appear in at least one concept so no content is lost!',
              ].join('\n'),
            },
            LectureIndexSchema,
          )
          return res
        }),
      )

      lectureTitles[lec.number] = chunkResults[0]?.title.trim() || lec.titleHint
      for (const r of chunkResults) {
        for (const sk of r.skip_slides) {
          skippedSlides.push({ lecture: lec.number, slide: sk.slide, reason: sk.reason })
        }
      }

      // Merge concepts with same normalized id within the lecture
      const byId = new Map<string, ConceptNode>()
      for (const r of chunkResults) {
        for (const c of r.concepts) {
          const validSlides = [
            ...new Set(c.slides.filter((n) => n >= 1 && n <= lec.slides.length)),
          ].sort((a, b) => a - b)
          if (validSlides.length === 0) continue
          const cid = conceptId(c.name)
          const existing = byId.get(cid)
          if (existing) {
            existing.slides = [...new Set([...existing.slides, ...validSlides])].sort((a, b) => a - b)
            existing.importance = Math.max(existing.importance, Math.min(3, Math.max(1, Math.round(c.importance || 2))))
            existing.summary = `${existing.summary}; ${c.summary}`.slice(0, 260)
          } else {
            byId.set(cid, {
              id: `L${lec.number}:${cid}`,
              lecture: lec.number,
              name: c.name.trim(),
              slides: validSlides,
              importance: Math.min(3, Math.max(1, Math.round(c.importance || 2))),
              summary: c.summary.trim(),
              examQuestions: [],
              targetCards: 0,
            })
          }
        }
      }
      // Rescue any non-skipped slide that the indexer accidentally omitted
      const covered = new Set<number>([
        ...skippedSlides.filter((s) => s.lecture === lec.number).map((s) => s.slide),
        ...[...byId.values()].flatMap((c) => c.slides),
      ])
      const missed = lec.slides.map((s) => s.slide).filter((s) => !covered.has(s))
      if (missed.length > 0 && byId.size > 0) {
        const nodes = [...byId.values()]
        for (const s of missed) {
          // Attach to nearest concept by slide number
          const nearest = nodes.reduce((best, cur) =>
            Math.abs((cur.slides[0] ?? 1) - s) < Math.abs((best.slides[0] ?? 1) - s) ? cur : best,
          )
          nearest.slides = [...new Set([...nearest.slides, s])].sort((a, b) => a - b)
        }
      }
      return [...byId.values()]
    }),
  )

  const concepts: ConceptNode[] = indexedLectures.flat()
  const allExamQs = await examPromise
  const standaloneExamQs = allExamQs.filter((q) => q.standalone)

  // === PASS 1C: Embedding-Clustered + Batched Exam Family Mapping (Zero dropped questions!) ===
  let mappedFamiliesCount = 0
  if (standaloneExamQs.length > 0 && concepts.length > 0) {
    const validLectures = new Set(course.lectures.map((l) => l.number))
    const examVecs = await llm.embed(
      standaloneExamQs.map((q) => q.text),
      'b-p1-embed-exams',
      config.embedModel,
    )
    const conceptTexts = concepts.map((c) => {
      const lec = course.lectures.find((l) => l.number === c.lecture)!
      const snippet = c.slides
        .map((s) => lec.slides[s - 1]?.text ?? '')
        .join(' ')
        .slice(0, 450)
      return `L${c.lecture} ${c.name}: ${c.summary} ${snippet}`
    })
    const conceptVecs = await llm.embed(conceptTexts, 'b-p1-embed-concepts', config.embedModel)

    const examClusters = clusterByCosine(examVecs, 0.85)
    const families = examClusters.map((idxs, idx) => {
      const members = idxs.map((i) => standaloneExamQs[i]!)
      const best = members.reduce((a, b) => (b.text.length > a.text.length ? b : a))
      const papers = new Set(members.map((m) => m.paper)).size
      const vec = examVecs[idxs[0]!]!
      const topConcepts = conceptVecs
        .map((cv, ci) => ({ ci, sim: cosineSimilarity(vec, cv) }))
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 4)
      return {
        id: `F${idx + 1}`,
        question: best.text,
        papers,
        topConcepts,
      }
    })

    const conceptById = new Map(concepts.map((c) => [c.id, c]))
    const lectureSummary = course.lectures
      .map((l) => `L${l.number}: ${lectureTitles[l.number]}`)
      .join(' | ')

    const BATCH = 25
    const familyBatches: (typeof families)[] = []
    for (let i = 0; i < families.length; i += BATCH) {
      familyBatches.push(families.slice(i, i + BATCH))
    }

    const assignmentBatches = await Promise.all(
      familyBatches.map(async (batch, bIdx) => {
        const lines = batch
          .map((f) => {
            const cands = f.topConcepts
              .map(({ ci, sim }) => {
                const c = concepts[ci]!
                return `${c.id} ("${c.name}" - ${c.summary.slice(0, 80)}, sim=${sim.toFixed(2)})`
              })
              .join(' ; ')
            return `${f.id} [asked ${f.papers}x]: ${f.question}\n  Candidates: ${cands}`
          })
          .join('\n')

        const res = await llm.completeJson(
          {
            model: config.mapModel,
            tag: `b-p1-exammap:b${bIdx}`,
            effort: 'low',
            system: [
              'You map past exam question families to the best matching course concept dossier, or mark them as off-slide for the matching lecture.',
              'Write in the language of the course. Plain text only.',
            ].join('\n'),
            prompt: [
              `Course lectures: ${lectureSummary}`,
              '',
              'Exam question families with their top embedding-matched concepts:',
              lines,
              '',
              'Return an assignment for EVERY family_id above:',
              '- concept_id: exact candidate concept id (e.g. "L3:some-slug") if that concept covers the topic, OR "OFF_SLIDE" if none of the candidates actually cover it (still part of this course), OR "OUT_OF_SCOPE" if clearly from a different chapter/course not in the lectures list.',
              '- lecture: matching lecture number (0 if OUT_OF_SCOPE).',
              '- new_concept_name: if concept_id="OFF_SLIDE", a short canonical topic name (<=6 words); otherwise "".',
              '- off_slide: true if the question asks something beyond what the slide summary covers (still attach to the concept if related so the writer answers it!), false if slides cover it directly.',
            ].join('\n'),
          },
          ExamFamilyMatchSchema,
        )
        return res.assignments
      }),
    )

    const famById = new Map(families.map((f) => [f.id, f]))
    for (const a of assignmentBatches.flat()) {
      const fam = famById.get(a.family_id.trim())
      if (!fam || a.concept_id === 'OUT_OF_SCOPE') continue
      let target = conceptById.get(a.concept_id.trim())
      if (!target && validLectures.has(a.lecture)) {
        const name = a.new_concept_name.trim() || 'Exam Topic'
        const cid = `L${a.lecture}:exam-${conceptId(name)}`
        target = conceptById.get(cid)
        if (!target) {
          target = {
            id: cid,
            lecture: a.lecture,
            name,
            slides: [],
            importance: 3,
            summary: 'Recurring past exam topic not directly covered on one slide.',
            examQuestions: [],
            targetCards: 0,
          }
          concepts.push(target)
          conceptById.set(cid, target)
        }
      }
      if (!target) continue
      mappedFamiliesCount++
      target.examQuestions.push({
        question: fam.question,
        papers: fam.papers,
        offSlide: a.off_slide || target.slides.length === 0,
      })
    }
  }

  // === Pure Code Budget Allocator ===
  const budget = Math.ceil(GOAL_DENSITY[goal] * course.totalSlides)
  const targetTotal = Math.ceil(budget * 1.06)

  // Every concept gets a weight from exam frequency + slide span + importance
  const weights = concepts.map((c) => {
    const examScore = c.examQuestions.reduce((sum, e) => sum + e.papers * 1.8 + 1.5, 0)
    const slideScore = Math.min(c.slides.length, 10) * (0.4 + 0.35 * c.importance)
    return Math.max(0.5, examScore + slideScore)
  })
  const weightSum = weights.reduce((s, w) => s + w, 0) || 1

  // First ensure concepts with exam questions get at least min(examQuestions.length, 6) cards
  let allocated = 0
  const maxPerConcept = (c: ConceptNode) =>
    Math.min(18, Math.max(2, c.slides.length * 2 + c.examQuestions.length * 2))

  for (let i = 0; i < concepts.length; i++) {
    const c = concepts[i]!
    const share = Math.round((weights[i]! / weightSum) * targetTotal)
    const minExam = c.examQuestions.length > 0 ? Math.min(c.examQuestions.length, 5) : 0
    const k = Math.min(maxPerConcept(c), Math.max(minExam, share))
    c.targetCards = k
    allocated += k
  }

  // Rebalance to hit targetTotal closely
  const rankedIdx = concepts
    .map((c, i) => ({ i, w: weights[i]!, exam: c.examQuestions.length }))
    .sort((a, b) => b.exam - a.exam || b.w - a.w)

  let guard = 0
  while (allocated < targetTotal && guard < 2000) {
    let progressed = false
    for (const { i } of rankedIdx) {
      if (allocated >= targetTotal) break
      const c = concepts[i]!
      if (c.targetCards < maxPerConcept(c)) {
        c.targetCards++
        allocated++
        progressed = true
      }
    }
    if (!progressed) break
    guard++
  }
  while (allocated > targetTotal && guard < 4000) {
    let progressed = false
    for (const { i } of [...rankedIdx].reverse()) {
      if (allocated <= targetTotal) break
      const c = concepts[i]!
      const floor = c.examQuestions.length > 0 ? 1 : 0
      if (c.targetCards > floor) {
        c.targetCards--
        allocated--
        progressed = true
      }
    }
    if (!progressed) break
    guard++
  }

  // === PASS 2: Concept-Scoped Evidence Dossier Synthesis ===
  const activeConcepts = concepts.filter((c) => c.targetCards > 0)

  const draftCardsNested = await Promise.all(
    activeConcepts.map(async (c, idx) => {
      const lec = course.lectures.find((l) => l.number === c.lecture)!
      const slidesText =
        c.slides.length > 0
          ? c.slides
              .map((s) => `[Slide ${s}] ${lec.slides[s - 1]?.text || '(visual/low-text slide - read image!)'}`)
              .join('\n')
          : `(Exam-only dossier for Lecture ${c.lecture}: "${lectureTitles[c.lecture]}". Answer only exam questions grounded in established domain theory; skip course-specific photo/anecdote trivia!)`

      // Attach ALL slide PNGs for this concept (up to maxPngsPerConcept, prioritizing low-text/visual slides)
      const orderedSlides = [...c.slides].sort((a, b) => {
        const la = lec.slides[a - 1]?.lowText ? 0 : 1
        const lb = lec.slides[b - 1]?.lowText ? 0 : 1
        return la - lb || a - b
      })
      const pngSlides = orderedSlides.slice(0, config.maxPngsPerConcept).sort((a, b) => a - b)
      const images: ImageInput[] = await Promise.all(
        pngSlides.map(async (s) => ({
          label: `Picture of slide ${s}:`,
          pngBase64: await readPngBase64(lec.slides[s - 1]!.pngPath),
          detail: 'auto' as const,
        })),
      )

      const examBlock =
        c.examQuestions.length > 0
          ? [
              `Past exam questions linked to "${c.name}" (HIGH PRIORITY - make sure your cards cover every standalone exam question accurately, phrasing cards to match these exam angles!):`,
              ...c.examQuestions
                .sort((a, b) => b.papers - a.papers)
                .map(
                  (e, i) =>
                    `${i + 1}. [asked ${e.papers}x${e.offSlide ? ', may be off-slide - answer accurately from domain knowledge if not on slides' : ''}] ${e.question}`,
                ),
            ].join('\n')
          : 'No past exam questions directly linked to this concept.'

      const res = await llm.completeJson(
        {
          model: config.writerModel,
          tag: `b-p2-synth:L${c.lecture}c${idx}`,
          effort: config.writerEffort,
          system: [
            'You are an expert university exam tutor creating atomic, high-yield Anki flashcards directly from a concept dossier (slides + pictures + past exam questions).',
            'Rules:',
            `- Write up to ${c.targetCards} non-overlapping atomic cards for this concept (each testing ONE distinct fact, mechanism, formula, contrast, or complete list; skip filler if fewer real exam-worthy facts exist).`,
            '- VISUAL GROUNDING: Read EVERY attached slide picture carefully! Extract quantitative chart findings, diagram axes/quadrants, framework components, table comparisons, and named examples shown in figures.',
            '- EXAM COVERAGE: Cover every linked standalone past exam question first, matching its exam angle and ensuring the answer is exam-complete (covering all key parts/conditions in 10-16 concise words, not a clipped stub!). For off-slide exam questions, answer accurately from domain expertise (is_exam_card=true, from_slides=false) ONLY if answerable from established academic knowledge; NEVER guess course-specific slide photo trivia or unseen exam scenarios.',
            '- CLARITY: Never write vague 1-word open clozes where synonyms could fit. When a slide lists 3-6 canonical items, use cloze-list for the full set instead of ambiguous name-two. Never write circular why-cards, photo-caption trivia ("X wearing a hat"), or motivational slogans.',
            '- Never write cards about course logistics, dates, grading, or guest schedules.',
            ROLE_GUIDE,
          ].join('\n'),
          images,
          prompt: [
            `Lecture ${c.lecture}: ${lectureTitles[c.lecture]}`,
            `Concept: ${c.name} (Summary: ${c.summary})`,
            `Target cards to write: ${c.targetCards}`,
            '',
            'Concept slides (also inspect the attached slide pictures above!):',
            slidesText,
            '',
            examBlock,
          ].join('\n'),
        },
        DossierCardsSchema,
      )

      const maxPapers = c.examQuestions.reduce((m, e) => Math.max(m, e.papers), 0)
      return res.cards.map((card): DraftCard => ({
        concept: card.concept.trim() || c.name,
        lecture: c.lecture,
        slide: c.slides.includes(card.slide) ? card.slide : (c.slides[0] ?? 1),
        role: card.role,
        front: card.front,
        answers: card.answers,
        labels: card.labels,
        extra: card.extra,
        code: card.code,
        ...(card.is_exam_card
          ? { exam: { papers: Math.max(1, maxPapers), fromSlides: card.from_slides } }
          : {}),
      }))
    }),
  )

  const rawDrafts = draftCardsNested.flat()

  // === Close Gate: Deterministic Validator + <=1 Visual Repair + Semantic Dedup ===
  const gated = await gateAndRepairCards({
    drafts: rawDrafts,
    course,
    lectureTitles,
    llm,
    repairModel: config.repairModel,
    embedModel: config.embedModel,
    semanticDedupThreshold: config.semanticDedupThreshold,
  })

  const slidesByLecture = new Map(course.lectures.map((l) => [l.number, l.slides.length]))
  const finalCards = trimToBudgetBalanced(gated.kept, budget, slidesByLecture)

  return {
    arch: 'arch-b-evidence-synthesis',
    config,
    courseId: course.id,
    goal,
    cards: finalCards,
    dropped: gated.dropped,
    lectureTitles,
    effort: llm.snapshotEffort(),
    artifacts: {
      pass1_summary: {
        conceptsIndexed: concepts.length,
        activeConcepts: activeConcepts.length,
        skippedSlides: skippedSlides.length,
        examQuestionsStandalone: standaloneExamQs.length,
        examFamiliesMapped: mappedFamiliesCount,
        budget,
      },
      pass2_summary: {
        rawDrafts: rawDrafts.length,
        repairedCount: gated.repairedCount,
        semanticDedupDropped: gated.semanticDedupDropped,
        finalCards: finalCards.length,
      },
    },
  }
}
