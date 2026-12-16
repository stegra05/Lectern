/**
 * Architecture D: Hybrid Evidence Synthesis + Verified Visual Dossier Harness.
 *
 * Combines Arch B v2's strength (multimodal concept indexing + embedding-clustered exam mapping +
 * per-concept self-trimming -> high exam coverage, low cost, fast speed) with Arch C's strength
 * (guaranteed full slide visual coverage at detail='auto' + inline deterministic verifier +
 * conditional Turn 2 repair/visual recovery + embedding exam-gap sweep -> low variance, zero defects,
 * high figure recall, and strong robustness even on cheap or small models).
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
  type ExportedCard,
  type Goal,
  type PreppedCourse,
} from '../types.ts'
import { checkCard } from '../validate.ts'

export interface ArchDConfig {
  indexModel?: string
  mapModel?: string
  writerModel?: string
  repairModel?: string
  gapModel?: string
  examModel?: string
  embedModel?: string
  writerEffort?: 'none' | 'low' | 'medium'
  maxSlidesPerDossier?: number
  enableSecondTurnRefinement?: boolean
  enableExamGapSweep?: boolean
  semanticDedupThreshold?: number
  budgetOverfill?: number
}

const HybridIndexSchema = z.object({
  title: z.string(),
  skip_slides: z.array(z.object({ slide: z.number(), reason: z.string() })),
  concepts: z.array(
    z.object({
      name: z.string(),
      slides: z.array(z.number()),
      visual_slides: z.array(z.number()),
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

const HybridDossierSchema = z.object({
  cards: z.array(
    CardOutputSchema.extend({
      is_exam_card: z.boolean(),
      from_slides: z.boolean(),
    }),
  ),
  slide_notes: z.array(
    z.object({
      slide: z.number(),
      status: z.enum(['covered', 'skipped']),
      reason: z.string(),
    }),
  ),
})

const GapCardsSchema = z.object({
  cards: z.array(
    CardOutputSchema.extend({
      lecture: z.number(),
      papers: z.number(),
    }),
  ),
})

interface DossierNode {
  id: string
  lecture: number
  name: string
  slides: number[]
  visualSlides: number[]
  importance: number
  summary: string
  examQuestions: { question: string; papers: number; offSlide: boolean }[]
  targetCards: number
}

function normQuestion(q: string): string {
  return q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export async function runArchD(
  course: PreppedCourse,
  goal: Goal,
  llm: MeteredLLM,
  rawConfig: ArchDConfig = {},
): Promise<ArchResult> {
  const indexModel = rawConfig.indexModel ?? 'gpt-6-luna'
  const writerModel = rawConfig.writerModel ?? 'gpt-6.1-terra'
  const config = {
    indexModel,
    mapModel: rawConfig.mapModel ?? indexModel,
    writerModel,
    repairModel: rawConfig.repairModel ?? writerModel,
    gapModel: rawConfig.gapModel ?? writerModel,
    examModel: rawConfig.examModel ?? indexModel,
    embedModel: rawConfig.embedModel,
    writerEffort: rawConfig.writerEffort ?? ('low' as const),
    maxSlidesPerDossier: rawConfig.maxSlidesPerDossier ?? 8,
    enableSecondTurnRefinement: rawConfig.enableSecondTurnRefinement ?? true,
    enableExamGapSweep: rawConfig.enableExamGapSweep ?? true,
    semanticDedupThreshold: rawConfig.semanticDedupThreshold ?? 0.89,
    budgetOverfill: rawConfig.budgetOverfill ?? 1.06,
  }

  const langHint =
    course.language === 'de'
      ? 'German (keep English technical terms where the slides use them)'
      : 'English'

  // === STAGE 1A + 1B in parallel: Multimodal Concept+Visual Index & Exam Extraction ===
  const examPromise: Promise<ExtractedExamQuestion[]> =
    course.exams.length > 0
      ? extractExamQuestions(course.exams, llm, config.examModel)
      : Promise.resolve([])

  const lectureTitles: Record<number, string> = {}
  const skippedSlides: { lecture: number; slide: number; reason: string }[] = []

  const indexedLectures = await Promise.all(
    course.lectures.map(async (lec) => {
      const chunks: (typeof lec.slides)[] = []
      const CHUNK = 24
      for (let i = 0; i < lec.slides.length; i += CHUNK) {
        chunks.push(lec.slides.slice(i, i + CHUNK))
      }

      const chunkResults = await Promise.all(
        chunks.map(async (chunk, cIdx) => {
          const textBlock = chunk
            .map((s) => `[Slide ${s.slide}] ${s.text || '(visual/low-text slide)'}`)
            .join('\n')
          const images: ImageInput[] = await Promise.all(
            chunk.map(async (s) => ({
              label: `Slide ${s.slide}:`,
              pngBase64: await readPngBase64(s.pngPath),
              detail: 'low' as const,
            })),
          )
          return llm.completeJson(
            {
              model: config.indexModel,
              tag: `d-p1-index:L${lec.number}c${cIdx}`,
              effort: 'low',
              system: [
                'You partition a university lecture into coherent study concepts, map every teachable slide, and explicitly flag every slide containing visual diagrams, charts, frameworks, tables, or formulas.',
                `Write in ${langHint}. Plain text only.`,
              ].join('\n'),
              images,
              prompt: [
                `Lecture ${lec.number} (${lec.titleHint}), slides ${chunk[0]!.slide}..${chunk.at(-1)!.slide}:`,
                textBlock,
                '',
                'Partition every teachable slide into coherent concepts (typically 1-6 slides each):',
                '- title: concise lecture title (<=36 chars, no lecture number).',
                '- skip_slides: ONLY pure title, agenda, logistics, grading, reading list, blank, or decorative-only photo slides.',
                '- NEVER skip a slide that contains a chart, graph, diagram, matrix, formula, table, or named case/example.',
                '- concepts[]: name (<=6 words), slides[] (exact slide numbers), visual_slides[] (subset of slides[] that rely on charts, figures, frameworks, diagrams, tables, or equations), importance (3=core framework/formula/exam pillar, 2=standard concept, 1=secondary example), summary (1 short line).',
                'Every non-skipped slide MUST appear in at least one concept.',
              ].join('\n'),
            },
            HybridIndexSchema,
          )
        }),
      )

      lectureTitles[lec.number] = chunkResults[0]?.title.trim() || lec.titleHint
      for (const r of chunkResults) {
        for (const sk of r.skip_slides) {
          skippedSlides.push({ lecture: lec.number, slide: sk.slide, reason: sk.reason })
        }
      }

      const skippedSet = new Set(
        skippedSlides.filter((s) => s.lecture === lec.number).map((s) => s.slide),
      )

      const byId = new Map<string, DossierNode>()
      for (const r of chunkResults) {
        for (const c of r.concepts) {
          const validSlides = [
            ...new Set(c.slides.filter((n) => n >= 1 && n <= lec.slides.length)),
          ].sort((a, b) => a - b)
          if (validSlides.length === 0) continue
          const validVisual = validSlides.filter(
            (n) => c.visual_slides.includes(n) || Boolean(lec.slides[n - 1]?.lowText),
          )
          const cid = conceptId(c.name)
          const existing = byId.get(cid)
          if (existing) {
            existing.slides = [...new Set([...existing.slides, ...validSlides])].sort((a, b) => a - b)
            existing.visualSlides = [...new Set([...existing.visualSlides, ...validVisual])].sort(
              (a, b) => a - b,
            )
            existing.importance = Math.max(
              existing.importance,
              Math.min(3, Math.max(1, Math.round(c.importance || 2))),
            )
            existing.summary = `${existing.summary}; ${c.summary}`.slice(0, 260)
          } else {
            byId.set(cid, {
              id: `L${lec.number}:${cid}`,
              lecture: lec.number,
              name: c.name.trim(),
              slides: validSlides,
              visualSlides: validVisual,
              importance: Math.min(3, Math.max(1, Math.round(c.importance || 2))),
              summary: c.summary.trim(),
              examQuestions: [],
              targetCards: 0,
            })
          }
        }
      }

      // Deterministically rescue any non-skipped slide omitted by the indexer
      const covered = new Set<number>([
        ...skippedSet,
        ...[...byId.values()].flatMap((c) => c.slides),
      ])
      const missed = lec.slides.map((s) => s.slide).filter((s) => !covered.has(s))
      if (missed.length > 0 && byId.size > 0) {
        const nodes = [...byId.values()]
        for (const s of missed) {
          const nearest = nodes.reduce((best, cur) =>
            Math.abs((cur.slides[0] ?? 1) - s) < Math.abs((best.slides[0] ?? 1) - s) ? cur : best,
          )
          nearest.slides = [...new Set([...nearest.slides, s])].sort((a, b) => a - b)
          if (lec.slides[s - 1]?.lowText && !nearest.visualSlides.includes(s)) {
            nearest.visualSlides = [...nearest.visualSlides, s].sort((a, b) => a - b)
          }
        }
      } else if (missed.length > 0 && byId.size === 0) {
        // Guard against empty concept index on short/unusual decks
        const allSlides = lec.slides.map((s) => s.slide).filter((s) => !skippedSet.has(s))
        if (allSlides.length > 0) {
          byId.set('core', {
            id: `L${lec.number}:core`,
            lecture: lec.number,
            name: lectureTitles[lec.number] || lec.titleHint,
            slides: allSlides,
            visualSlides: allSlides.filter((s) => lec.slides[s - 1]?.lowText),
            importance: 2,
            summary: 'Core lecture concepts.',
            examQuestions: [],
            targetCards: 0,
          })
        }
      }

      // Guaranteed visual budget split: shard any dossier exceeding maxSlidesPerDossier
      // so Stage 2 sees 100% of every dossier's PNGs at detail='auto' with zero truncation.
      const splitDossiers: DossierNode[] = []
      for (const node of byId.values()) {
        if (node.slides.length <= config.maxSlidesPerDossier) {
          splitDossiers.push(node)
          continue
        }
        const parts = Math.ceil(node.slides.length / config.maxSlidesPerDossier)
        const partSize = Math.ceil(node.slides.length / parts)
        for (let p = 0; p < parts; p++) {
          const slice = node.slides.slice(p * partSize, (p + 1) * partSize)
          if (slice.length === 0) continue
          splitDossiers.push({
            id: `${node.id}-p${p + 1}`,
            lecture: node.lecture,
            name: `${node.name} (Part ${p + 1})`,
            slides: slice,
            visualSlides: node.visualSlides.filter((s) => slice.includes(s)),
            importance: node.importance,
            summary: node.summary,
            examQuestions: [],
            targetCards: 0,
          })
        }
      }
      return splitDossiers
    }),
  )

  const dossiers: DossierNode[] = indexedLectures.flat()
  const allExamQs = await examPromise
  const standaloneExamQs = allExamQs.filter((q) => q.standalone)

  // === STAGE 1C: Embedding-Clustered + Batched Exam Family Mapping ===
  let mappedFamiliesCount = 0
  if (standaloneExamQs.length > 0 && dossiers.length > 0) {
    const validLectures = new Set(course.lectures.map((l) => l.number))
    const examVecs = await llm.embed(
      standaloneExamQs.map((q) => q.text),
      'd-p1-embed-exams',
      config.embedModel,
    )
    const dossierTexts = dossiers.map((d) => {
      const lec = course.lectures.find((l) => l.number === d.lecture)!
      const snippet = d.slides
        .map((s) => lec.slides[s - 1]?.text ?? '')
        .join(' ')
        .slice(0, 450)
      return `L${d.lecture} ${d.name}: ${d.summary} ${snippet}`
    })
    const dossierVecs = await llm.embed(dossierTexts, 'd-p1-embed-dossiers', config.embedModel)

    const examClusters = clusterByCosine(examVecs, 0.85)
    const families = examClusters.map((idxs, idx) => {
      const members = idxs.map((i) => standaloneExamQs[i]!)
      const best = members.reduce((a, b) => (b.text.length > a.text.length ? b : a))
      const papers = new Set(members.map((m) => m.paper)).size
      const vec = examVecs[idxs[0]!]!
      const topDossiers = dossierVecs
        .map((dv, di) => ({ di, sim: cosineSimilarity(vec, dv) }))
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 4)
      return { id: `F${idx + 1}`, question: best.text, papers, topDossiers }
    })

    const dossierById = new Map(dossiers.map((d) => [d.id, d]))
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
            const cands = f.topDossiers
              .map(({ di, sim }) => {
                const d = dossiers[di]!
                return `${d.id} ("${d.name}" - ${d.summary.slice(0, 80)}, sim=${sim.toFixed(2)})`
              })
              .join(' ; ')
            return `${f.id} [asked ${f.papers}x]: ${f.question}\n  Candidates: ${cands}`
          })
          .join('\n')

        const res = await llm.completeJson(
          {
            model: config.mapModel,
            tag: `d-p1-exammap:b${bIdx}`,
            effort: 'low',
            system: [
              'You map past exam question families to the best matching course concept dossier, or mark them as off-slide for the matching lecture.',
              'Write in the language of the course. Plain text only.',
            ].join('\n'),
            prompt: [
              `Course lectures: ${lectureSummary}`,
              '',
              'Exam question families with their top embedding-matched dossiers:',
              lines,
              '',
              'Return an assignment for EVERY family_id above:',
              '- concept_id: exact candidate id if it covers the topic, OR "OFF_SLIDE" if none cover it (still part of this course), OR "OUT_OF_SCOPE" if clearly outside the course lectures.',
              '- lecture: matching lecture number (0 if OUT_OF_SCOPE).',
              '- new_concept_name: if concept_id="OFF_SLIDE", a short canonical topic name (<=6 words); otherwise "".',
              '- off_slide: true if the question asks beyond the slide summary, false if covered directly.',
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
      let target = dossierById.get(a.concept_id.trim())
      if (!target && validLectures.has(a.lecture)) {
        const name = a.new_concept_name.trim() || 'Exam Topic'
        const cid = `L${a.lecture}:exam-${conceptId(name)}`
        target = dossierById.get(cid)
        if (!target) {
          target = {
            id: cid,
            lecture: a.lecture,
            name,
            slides: [],
            visualSlides: [],
            importance: 3,
            summary: 'Recurring past exam topic not directly covered on one slide.',
            examQuestions: [],
            targetCards: 0,
          }
          dossiers.push(target)
          dossierById.set(cid, target)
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

  // === STAGE 1D: Global Code Budget Allocator (with visual-slide priority) ===
  const budget = Math.ceil(GOAL_DENSITY[goal] * course.totalSlides)
  const targetTotal = Math.ceil(budget * config.budgetOverfill)

  const weights = dossiers.map((d) => {
    const examScore = d.examQuestions.reduce((sum, e) => sum + e.papers * 1.8 + 1.5, 0)
    const slideScore = Math.min(d.slides.length, 8) * (0.4 + 0.35 * d.importance)
    const visualBonus = d.visualSlides.length * 0.35
    return Math.max(0.5, examScore + slideScore + visualBonus)
  })
  const weightSum = weights.reduce((s, w) => s + w, 0) || 1

  let allocated = 0
  const maxPerDossier = (d: DossierNode) =>
    Math.min(18, Math.max(2, d.slides.length * 2 + d.examQuestions.length * 2))

  for (let i = 0; i < dossiers.length; i++) {
    const d = dossiers[i]!
    const share = Math.round((weights[i]! / weightSum) * targetTotal)
    const minExam = d.examQuestions.length > 0 ? Math.min(d.examQuestions.length, 5) : 0
    const k = Math.min(maxPerDossier(d), Math.max(minExam, share))
    d.targetCards = k
    allocated += k
  }

  const rankedIdx = dossiers
    .map((d, i) => ({ i, w: weights[i]!, exam: d.examQuestions.length, vis: d.visualSlides.length }))
    .sort((a, b) => b.exam - a.exam || b.vis - a.vis || b.w - a.w)

  let guard = 0
  while (allocated < targetTotal && guard < 2000) {
    let progressed = false
    for (const { i } of rankedIdx) {
      if (allocated >= targetTotal) break
      const d = dossiers[i]!
      if (d.targetCards < maxPerDossier(d)) {
        d.targetCards++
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
      const d = dossiers[i]!
      const floor = d.examQuestions.length > 0 ? 1 : 0
      if (d.targetCards > floor) {
        d.targetCards--
        allocated--
        progressed = true
      }
    }
    if (!progressed) break
    guard++
  }

  // === STAGE 2: Verified Visual Dossier Synthesis (Inline Gate + Conditional Turn 2) ===
  const activeDossiers = dossiers.filter((d) => d.targetCards > 0)
  let cleanTurn1Count = 0
  let refinedTurn2Count = 0
  let inlineRejectedTotal = 0
  let inlineRecoveredTotal = 0
  let visualSlidesTagged = 0
  let visualSlidesCovered = 0

  const dossierDraftsNested = await Promise.all(
    activeDossiers.map(async (d, idx) => {
      const lec = course.lectures.find((l) => l.number === d.lecture)!
      const title = lectureTitles[d.lecture] ?? lec.titleHint
      const idCounter = new Map<string, number>()

      const slidesText =
        d.slides.length > 0
          ? d.slides
              .map(
                (s) =>
                  `[Slide ${s}]${d.visualSlides.includes(s) ? ' [VISUAL]' : ''} ${lec.slides[s - 1]?.text || '(visual/low-text slide - inspect image!)'}`,
              )
              .join('\n')
          : `(Exam-only dossier for Lecture ${d.lecture}: "${title}". Answer only exam questions grounded in established domain theory; skip course-specific photo/anecdote trivia.)`

      // 100% of dossier slides fit under maxSlidesPerDossier -> zero PNG truncation!
      const images: ImageInput[] = await Promise.all(
        d.slides.map(async (s) => ({
          label: `Picture of Slide ${s}${d.visualSlides.includes(s) ? ' [VISUAL - inspect chart/diagram]' : ''}:`,
          pngBase64: await readPngBase64(lec.slides[s - 1]!.pngPath),
          detail: 'auto' as const,
        })),
      )

      const examBlock =
        d.examQuestions.length > 0
          ? [
              `Past exam questions linked to "${d.name}" (HIGH PRIORITY - match their exam angle accurately):`,
              ...d.examQuestions
                .sort((a, b) => b.papers - a.papers)
                .map(
                  (e, i) =>
                    `${i + 1}. [asked ${e.papers}x${e.offSlide ? ', may be off-slide - answer from domain theory if valid' : ''}] ${e.question}`,
                ),
            ].join('\n')
          : 'No past exam questions directly linked to this dossier.'

      const visualLine =
        d.visualSlides.length > 0
          ? `Visual/figure slides requiring careful diagram/chart reading: [${d.visualSlides.join(', ')}].`
          : 'Inspect attached slide images alongside text.'

      const maxPapers = d.examQuestions.reduce((m, e) => Math.max(m, e.papers), 0)

      // Turn 1
      const res1 = await llm.completeJson(
        {
          model: config.writerModel,
          tag: `d-p2-synth:L${d.lecture}c${idx}t1`,
          effort: config.writerEffort,
          system: [
            'You are an expert university exam tutor creating atomic, high-yield Anki flashcards directly from a verified concept dossier (ALL slide PNGs + text + linked exam questions).',
            'Rules:',
            `- Write up to ${d.targetCards} non-overlapping atomic cards for this dossier (skip filler if fewer genuine exam-worthy facts exist).`,
            '- VISUAL GROUNDING: Inspect EVERY attached slide picture at full attention! Extract quantitative chart findings, diagram axes/quadrants, framework pillars, table comparisons, and named visual examples from [VISUAL] slides.',
            '- EXAM COMPLETENESS: Cover every linked standalone exam question accurately with crisp 10-16 word exam-complete answers (covering all key conditions/clauses, not clipped stubs). Never guess unseen exam scenarios or slide photo trivia.',
            '- CLARITY: Never write vague 1-word open clozes where synonyms could fit. Use cloze-list for full canonical sets (3-6 items) instead of ambiguous name-two unless an exam specifically asks for two. Never write circular why-cards, dangling references, or logistics/grading cards.',
            '- SLIDE ACCOUNTING: Fill slide_notes[] for each slide in this dossier with status="covered" or status="skipped" (with explicit reason, e.g., decorative photo only).',
            ROLE_GUIDE,
          ].join('\n'),
          images,
          prompt: [
            `Lecture ${d.lecture}: ${title}`,
            `Dossier: ${d.name} (Summary: ${d.summary})`,
            `Target cards to write: ${d.targetCards}`,
            visualLine,
            '',
            'Dossier slides:',
            slidesText,
            '',
            examBlock,
          ].join('\n'),
        },
        HybridDossierSchema,
      )

      const accepted: { draft: DraftCard; exported: ExportedCard }[] = []
      const seenFronts = new Set<string>()
      const rejected: { card: (typeof res1.cards)[number]; slide: number; problems: string[] }[] = []

      const processCards = (rawCards: typeof res1.cards, trackRejections: boolean) => {
        let added = 0
        for (const c of rawCards) {
          const slide = d.slides.includes(c.slide) ? c.slide : (d.slides[0] ?? 1)
          const draft: DraftCard = {
            concept: c.concept.trim() || d.name,
            lecture: d.lecture,
            slide,
            role: c.role,
            front: c.front,
            answers: c.answers,
            labels: c.labels,
            extra: c.extra,
            code: c.code,
            ...(c.is_exam_card
              ? { exam: { papers: Math.max(1, maxPapers), fromSlides: c.from_slides } }
              : {}),
          }
          const checked = checkCard(draft, course, title, idCounter)
          if (!checked.ok || !checked.exported) {
            if (trackRejections) rejected.push({ card: c, slide, problems: checked.problems })
            continue
          }
          const nf = normQuestion(checked.exported.question)
          if (seenFronts.has(nf)) continue
          seenFronts.add(nf)
          accepted.push({ draft, exported: checked.exported })
          added++
        }
        return added
      }

      processCards(res1.cards, true)
      inlineRejectedTotal += rejected.length

      const coveredSlides = new Set(accepted.map((a) => a.exported.slide))
      const skippedDecorSlides = new Set(
        res1.slide_notes
          .filter((n) => n.status === 'skipped' && /decor|title|agenda|logistic|blank|photo/i.test(n.reason))
          .map((n) => n.slide),
      )
      const missedVisualSlides = d.visualSlides.filter(
        (s) => !coveredSlides.has(s) && !skippedDecorSlides.has(s),
      )

      const underYield =
        accepted.length < Math.floor(d.targetCards * 0.65) &&
        d.slides.length >= 2 &&
        accepted.length < d.slides.length

      if (
        !config.enableSecondTurnRefinement ||
        (rejected.length === 0 && missedVisualSlides.length === 0 && !underYield)
      ) {
        cleanTurn1Count++
      } else {
        refinedTurn2Count++
        const headroom = Math.max(1, d.targetCards - accepted.length)
        const focusSlides = [
          ...new Set([
            ...rejected.map((r) => r.slide).filter((s) => d.slides.includes(s)),
            ...missedVisualSlides,
            ...(underYield ? d.slides.filter((s) => !coveredSlides.has(s)) : []),
          ]),
        ].slice(0, config.maxSlidesPerDossier)

        const focusImages: ImageInput[] = await Promise.all(
          focusSlides.map(async (s) => ({
            label: `Slide ${s} picture:`,
            pngBase64: await readPngBase64(lec.slides[s - 1]!.pngPath),
            detail: 'auto' as const,
          })),
        )

        const res2 = await llm.completeJson(
          {
            model: config.repairModel,
            tag: `d-p2-synth:L${d.lecture}c${idx}t2`,
            effort: 'low',
            system: [
              'You perform a targeted second-turn verification & visual recovery pass on one concept dossier.',
              'Fix the exact rejected cards listed below, extract missing facts from any missed [VISUAL] slides (or confirm decorative in slide_notes), and NEVER duplicate already-accepted card fronts.',
              ROLE_GUIDE,
            ].join('\n'),
            images: focusImages,
            prompt: [
              `Refine Dossier: ${d.name} (Lecture ${d.lecture}: ${title})`,
              `Target budget headroom remaining: up to ${headroom} additional valid cards.`,
              '',
              `Already accepted card fronts (${accepted.length}, DO NOT duplicate):`,
              accepted.map((a) => `- ${a.exported.question}`).join('\n') || '(none yet)',
              '',
              rejected.length > 0
                ? [
                    'Rejected cards to repair with exact validator problems:',
                    ...rejected.map(
                      (r, i) =>
                        `${i + 1}. Slide ${r.slide} | front="${r.card.front}" | answers=${JSON.stringify(r.card.answers)} | problems=${r.problems.join('; ')}`,
                    ),
                  ].join('\n')
                : 'No rejected cards.',
              '',
              missedVisualSlides.length > 0
                ? `Visual slides with 0 cards so far (inspect the attached PNGs closely and write atomic cards if they teach frameworks/charts/diagrams/tables, or mark decorative in slide_notes): [${missedVisualSlides.join(', ')}]\n${missedVisualSlides.map((s) => `[Slide ${s}] ${lec.slides[s - 1]?.text ?? ''}`).join('\n')}`
                : 'No missed visual slides.',
            ].join('\n'),
          },
          HybridDossierSchema,
        )

        const recovered = processCards(res2.cards.slice(0, headroom + rejected.length), false)
        if (rejected.length > 0) inlineRecoveredTotal += Math.min(rejected.length, recovered)
      }

      visualSlidesTagged += d.visualSlides.length
      const finalCovered = new Set(accepted.map((a) => a.exported.slide))
      visualSlidesCovered += d.visualSlides.filter((s) => finalCovered.has(s)).length

      return accepted.map((a) => a.draft)
    }),
  )

  const allDrafts = dossierDraftsNested.flat()

  // === STAGE 3A: Post-Synthesis Embedding Exam-Gap Sweep (Arch C strength) ===
  let examGapAdded = 0
  if (config.enableExamGapSweep && standaloneExamQs.length > 0 && allDrafts.length > 0) {
    const validLectures = new Set(course.lectures.map((l) => l.number))
    const [cardVecs, examVecs] = await Promise.all([
      llm.embed(
        allDrafts.map((c) => `${c.front} => ${c.answers.join(' / ')}`),
        'd-gap-embed-cards',
        config.embedModel,
      ),
      llm.embed(
        standaloneExamQs.map((q) => q.text),
        'd-gap-embed-exams',
        config.embedModel,
      ),
    ])

    const uncoveredIdx: number[] = []
    for (let i = 0; i < standaloneExamQs.length; i++) {
      const ev = examVecs[i]!
      let maxSim = 0
      for (const cv of cardVecs) {
        const s = cosineSimilarity(ev, cv)
        if (s > maxSim) maxSim = s
      }
      if (maxSim < 0.72) uncoveredIdx.push(i)
    }

    if (uncoveredIdx.length > 0) {
      const uncVecs = uncoveredIdx.map((i) => examVecs[i]!)
      const clusters = clusterByCosine(uncVecs, 0.85)
      const families = clusters
        .map((cIdxs) => {
          const members = cIdxs.map((ci) => standaloneExamQs[uncoveredIdx[ci]!]!)
          const best = members.reduce((a, b) => (b.text.length > a.text.length ? b : a))
          const papers = new Set(members.map((m) => m.paper)).size
          return { text: best.text, papers }
        })
        .sort((a, b) => b.papers - a.papers)
        .slice(0, Math.min(40, Math.max(15, Math.ceil(budget * 0.1))))

      const lecSummary = course.lectures
        .map((l) => `L${l.number}: ${lectureTitles[l.number]}`)
        .join(' | ')

      const res = await llm.completeJson(
        {
          model: config.gapModel,
          tag: 'd-p3-gap-sweep',
          effort: 'low',
          system: [
            `You write atomic, high-yield university flashcards in ${langHint} ONLY for uncovered past exam questions genuinely answerable from established domain knowledge for this course.`,
            'Rules:',
            '- SKIP any question belonging to a topic NOT in the lectures list, OR requiring an unseen exam figure/table/scenario, OR asking about a specific slide photo/anecdote.',
            '- Write at most 1 sharp, exam-complete atomic card per valid uncovered exam question (8-18 words, accurate, self-contained).',
            ROLE_GUIDE,
          ].join('\n'),
          prompt: [
            `Course lectures: ${lecSummary}`,
            '',
            `Uncovered past exam questions (${families.length} candidates):`,
            ...families.map((f, i) => `${i + 1}. [asked ${f.papers}x] ${f.text}`),
            '',
            'For each valid in-scope question, write 1 atomic card with its matching `lecture` number and `papers` count.',
          ].join('\n'),
        },
        GapCardsSchema,
      )

      const fallbackLec = course.lectures[0]?.number ?? 1
      for (const c of res.cards) {
        const lecNum = validLectures.has(c.lecture) ? c.lecture : fallbackLec
        allDrafts.push({
          lecture: lecNum,
          concept: c.concept,
          slide: 1,
          role: c.role,
          front: c.front,
          answers: c.answers,
          labels: c.labels,
          extra: c.extra,
          code: c.code,
          exam: { papers: Math.max(1, Math.round(c.papers || 1)), fromSlides: false },
        })
        examGapAdded++
      }
    }
  }

  // === STAGE 3B: Cross-Course Deterministic Gate, Residual Repair, Semantic Dedup & Balanced Trim ===
  const gated = await gateAndRepairCards({
    drafts: allDrafts,
    course,
    lectureTitles,
    llm,
    repairModel: config.repairModel,
    embedModel: config.embedModel,
    semanticDedupThreshold: config.semanticDedupThreshold,
    maxRepairs: 25,
  })

  const slidesByLecture = new Map(course.lectures.map((l) => [l.number, l.slides.length]))
  const finalCards = trimToBudgetBalanced(gated.kept, budget, slidesByLecture)

  return {
    arch: 'arch-d-hybrid',
    config,
    courseId: course.id,
    goal,
    cards: finalCards,
    dropped: gated.dropped,
    lectureTitles,
    effort: llm.snapshotEffort(),
    artifacts: {
      pass1_summary: {
        dossiersTotal: dossiers.length,
        activeDossiers: activeDossiers.length,
        skippedSlides: skippedSlides.length,
        examQuestionsStandalone: standaloneExamQs.length,
        examFamiliesMapped: mappedFamiliesCount,
        budget,
      },
      stage2_summary: {
        cleanTurn1: cleanTurn1Count,
        refinedTurn2: refinedTurn2Count,
        visualSlidesTagged,
        visualSlidesCovered,
        inlineRejected: inlineRejectedTotal,
        inlineRecovered: inlineRecoveredTotal,
      },
      stage3_summary: {
        rawDrafts: allDrafts.length,
        examGapAdded,
        repairedCount: gated.repairedCount,
        semanticDedupDropped: gated.semanticDedupDropped,
        finalCards: finalCards.length,
      },
    },
  }
}
