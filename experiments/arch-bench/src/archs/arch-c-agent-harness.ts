/**
 * Architecture C: Course Initializer + Parallel Single-Model Lecture Harness.
 *
 * Step 1: Course Initializer reads lecture outlines + extracted standalone exam questions -> per-lecture card budgets & exam assignments.
 * Step 2: Parallel per-lecture agent loop (1 model + 6 minimal tools + inline deterministic verifier + hard slide-checklist completion gate + live Meter + stale image pruning).
 * Step 3: Final cross-lecture semantic dedup.
 */

import { z } from 'zod'
import { ROLES } from '../../../../packages/engine/src/cards/roles.ts'
import {
  cosineSimilarity,
  type ImageInput,
  type MeteredLLM,
  type UnifiedMessage,
  type UnifiedToolCall,
  type UnifiedToolSpec,
} from '../llm.ts'
import { readPngBase64 } from '../prep.ts'
import {
  CardOutputSchema,
  clusterByCosine,
  extractExamQuestions,
  gateAndRepairCards,
  lectureOutline,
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
  type PreppedLecture,
} from '../types.ts'
import { checkCard } from '../validate.ts'

export interface ArchCConfig {
  initModel?: string
  agentModel?: string
  examModel?: string
  repairModel?: string
  gapModel?: string
  embedModel?: string
  agentEffort?: 'none' | 'low' | 'medium'
  maxTurns?: number
  perLectureCapUsd?: number
  semanticDedupThreshold?: number
  /** How many recent turns of slide PNGs to keep in active history (Manus context hygiene). */
  keepImageTurns?: number
  /** Split lectures longer than this many slides into parallel section workers. */
  maxSlidesPerWorker?: number
  /** Run a post-lecture embedding gap sweep for uncovered standalone past exam questions. */
  enableExamGapSweep?: boolean
}

const GapCardsSchema = z.object({
  cards: z.array(
    CardOutputSchema.extend({
      lecture: z.number(),
      papers: z.number(),
    }),
  ),
})

const InitPlanSchema = z.object({
  lectures: z.array(
    z.object({
      lecture: z.number(),
      title: z.string(),
      target_cards: z.number(),
      exam_question_ids: z.array(z.string()),
    }),
  ),
})

const CARD_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['concept', 'slide', 'role', 'front', 'answers', 'labels', 'extra', 'code', 'is_exam_card', 'from_slides'],
  properties: {
    concept: { type: 'string' },
    slide: { type: 'number' },
    role: { type: 'string', enum: [...ROLES] },
    front: { type: 'string' },
    answers: { type: 'array', items: { type: 'string' } },
    labels: { type: 'array', items: { type: 'string' } },
    extra: { type: 'string' },
    code: { type: 'string' },
    is_exam_card: { type: 'boolean' },
    from_slides: { type: 'boolean' },
  },
}

const TOOLS: UnifiedToolSpec[] = [
  {
    name: 'read_slides',
    description:
      'Read up to 8 slides from this lecture. Set include_images=true to inspect slide PNGs (always use true for slides with diagrams, figures, tables, formulas, or low text).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['pages', 'include_images'],
      properties: {
        pages: { type: 'array', items: { type: 'number' } },
        include_images: { type: 'boolean' },
      },
    },
  },
  {
    name: 'search_exams',
    description:
      'Search standalone past exam questions across the course by keyword (or pass empty string "" to list all exam questions assigned to this lecture).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: { query: { type: 'string' } },
    },
  },
  {
    name: 'search_deck',
    description:
      'Search flashcards already written across the course to avoid cross-lecture duplicates.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: { query: { type: 'string' } },
    },
  },
  {
    name: 'upsert_cards',
    description:
      'Validate and save a batch of flashcards (recommended 5-15 cards per call). Valid cards are saved immediately; invalid cards return exact validator problems to fix.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['cards'],
      properties: {
        cards: { type: 'array', items: CARD_ITEM_SCHEMA },
      },
    },
  },
  {
    name: 'mark_left_out',
    description:
      'Mark slide numbers that teach no exam-testable subject matter (title, agenda, logistics, grading, reading list, empty recap).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['slides', 'reason'],
      properties: {
        slides: { type: 'array', items: { type: 'number' } },
        reason: { type: 'string' },
      },
    },
  },
  {
    name: 'finish_lecture',
    description:
      'Complete this lecture. Refuses unless every slide 1..N is covered by >=1 card or marked left_out, and card count reaches at least 80% of target.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['summary'],
      properties: { summary: { type: 'string' } },
    },
  },
]

const UpsertCardInputSchema = CardOutputSchema.extend({
  is_exam_card: z.boolean(),
  from_slides: z.boolean(),
})

export async function runArchC(
  course: PreppedCourse,
  goal: Goal,
  llm: MeteredLLM,
  rawConfig: ArchCConfig = {},
): Promise<ArchResult> {
  const initModel = rawConfig.initModel ?? 'gpt-6.1-terra'
  const agentModel = rawConfig.agentModel ?? 'gpt-6.1-terra'
  const defaultAux = initModel.startsWith('gpt-6') ? 'gpt-6-luna' : initModel
  const config = {
    initModel,
    agentModel,
    examModel: rawConfig.examModel ?? defaultAux,
    repairModel: rawConfig.repairModel ?? defaultAux,
    gapModel: rawConfig.gapModel ?? agentModel,
    embedModel: rawConfig.embedModel,
    agentEffort: rawConfig.agentEffort ?? ('low' as const),
    maxTurns: rawConfig.maxTurns ?? 24,
    perLectureCapUsd: rawConfig.perLectureCapUsd ?? 1.25,
    semanticDedupThreshold: rawConfig.semanticDedupThreshold ?? 0.89,
    keepImageTurns: rawConfig.keepImageTurns ?? 2,
    maxSlidesPerWorker: rawConfig.maxSlidesPerWorker ?? 38,
    enableExamGapSweep: rawConfig.enableExamGapSweep ?? true,
  }

  const langHint =
    course.language === 'de'
      ? 'German (keep English technical terms where slides use them)'
      : 'English'

  const budget = Math.ceil(GOAL_DENSITY[goal] * course.totalSlides)

  // === STEP 1: Extract Exams + Course Initializer ===
  const allExamQs: ExtractedExamQuestion[] =
    course.exams.length > 0 ? await extractExamQuestions(course.exams, llm, config.examModel) : []
  const standaloneExamQs = allExamQs.filter((q) => q.standalone)
  const qById = new Map(standaloneExamQs.map((q) => [q.id, q]))

  const lectureTitles: Record<number, string> = {}
  const targetByLecture = new Map<number, number>()
  const examsByLecture = new Map<number, ExtractedExamQuestion[]>()

  if (course.lectures.length > 0) {
    const outlines = course.lectures
      .map((l) => `Lecture ${l.number} (${l.slides.length} slides, "${l.titleHint}"):\n${lectureOutline(l.slides, 90)}`)
      .join('\n\n')
    const examList =
      standaloneExamQs.length > 0
        ? standaloneExamQs.map((q) => `${q.id} (${q.paper}) ${q.text}`).join('\n')
        : '(no past exam papers)'

    const plan = await llm.completeJson(
      {
        model: config.initModel,
        tag: 'c-init',
        effort: 'low',
        system: [
          'You are the Course Initializer for a flashcard study system.',
          'Assign every lecture a concise title, its share of the total card budget (weighted by content density and exam frequency), and the exact past exam question IDs relevant to that lecture.',
        ].join('\n'),
        prompt: [
          `Total course card budget: ${budget} cards across ${course.totalSlides} slides (goal: ${goal}).`,
          '',
          'Lectures:',
          outlines,
          '',
          'Standalone past exam questions:',
          examList,
          '',
          `Return an entry for EVERY lecture number (${course.lectures.map((l) => l.number).join(', ')}). Sum of target_cards should approximately equal ${budget}.`,
        ].join('\n'),
      },
      InitPlanSchema,
    )

    for (const l of course.lectures) {
      const p = plan.lectures.find((x) => x.lecture === l.number)
      lectureTitles[l.number] = p?.title.trim() || l.titleHint
      const proportional = Math.max(4, Math.round((l.slides.length / course.totalSlides) * budget))
      const plannedTarget = p && p.target_cards > 0 ? Math.round(p.target_cards) : proportional
      // Keep per-lecture budget sane (between 0.5x and 2x proportional)
      targetByLecture.set(
        l.number,
        Math.min(Math.ceil(proportional * 2.0), Math.max(Math.floor(proportional * 0.5), plannedTarget)),
      )
      const assigned = (p?.exam_question_ids ?? [])
        .map((id) => qById.get(id.trim()))
        .filter((q): q is ExtractedExamQuestion => !!q)
      examsByLecture.set(l.number, assigned)
    }

    // Embedding-assisted exam recall safety net: attach any high-similarity exam question the 1-shot initializer missed
    if (standaloneExamQs.length > 0) {
      const lecDocs = course.lectures.map(
        (l) => `L${l.number} ${lectureTitles[l.number]}: ${lectureOutline(l.slides, 120).slice(0, 2500)}`,
      )
      const [lecVecs, examVecs] = await Promise.all([
        llm.embed(lecDocs, 'c-init-embed-lecs', config.embedModel),
        llm.embed(
          standaloneExamQs.map((q) => q.text),
          'c-init-embed-exams',
          config.embedModel,
        ),
      ])
      for (let qi = 0; qi < standaloneExamQs.length; qi++) {
        const q = standaloneExamQs[qi]!
        const qv = examVecs[qi]!
        let bestIdx = 0
        let bestSim = -1
        for (let li = 0; li < lecVecs.length; li++) {
          const s = cosineSimilarity(qv, lecVecs[li]!)
          if (s > bestSim) {
            bestSim = s
            bestIdx = li
          }
        }
        if (bestSim >= 0.48) {
          const lecNum = course.lectures[bestIdx]!.number
          const list = examsByLecture.get(lecNum) ?? []
          if (!list.some((x) => x.id === q.id)) {
            list.push(q)
            examsByLecture.set(lecNum, list)
          }
        }
      }
    }
  }

  // Shared deck view across parallel workers so search_deck sees live written cards
  const sharedSaved: ExportedCard[] = []
  const idCounterByLecture = new Map<number, Map<string, number>>()
  const getIdCounter = (lecNum: number) => {
    let m = idCounterByLecture.get(lecNum)
    if (!m) {
      m = new Map<string, number>()
      idCounterByLecture.set(lecNum, m)
    }
    return m
  }
  const workerReports: {
    lecture: number
    section: string
    target: number
    written: number
    turns: number
    finishedCleanly: boolean
    unaccountedSlides: number
    workerCostUsd: number
  }[] = []

  interface WorkerSpec {
    lec: PreppedLecture
    sectionLabel: string
    slides: PreppedLecture['slides']
    target: number
    lecExams: ExtractedExamQuestion[]
  }

  // Shard long lectures (>maxSlidesPerWorker) into contiguous sections so every worker finishes cleanly
  const workerSpecs: WorkerSpec[] = []
  for (const lec of course.lectures) {
    const lecTarget = targetByLecture.get(lec.number) ?? Math.max(5, Math.round(lec.slides.length * GOAL_DENSITY[goal]))
    const lecExams = examsByLecture.get(lec.number) ?? []
    if (lec.slides.length <= config.maxSlidesPerWorker) {
      workerSpecs.push({
        lec,
        sectionLabel: `1-${lec.slides.length}`,
        slides: lec.slides,
        target: lecTarget,
        lecExams,
      })
    } else {
      const numParts = Math.ceil(lec.slides.length / config.maxSlidesPerWorker)
      const partSize = Math.ceil(lec.slides.length / numParts)
      let assignedCards = 0
      for (let p = 0; p < numParts; p++) {
        const slice = lec.slides.slice(p * partSize, (p + 1) * partSize)
        if (slice.length === 0) continue
        const isLast = p === numParts - 1
        const partTarget = isLast
          ? Math.max(4, lecTarget - assignedCards)
          : Math.max(4, Math.round((slice.length / lec.slides.length) * lecTarget))
        assignedCards += partTarget
        workerSpecs.push({
          lec,
          sectionLabel: `${slice[0]!.slide}-${slice.at(-1)!.slide}`,
          slides: slice,
          target: partTarget,
          lecExams,
        })
      }
    }
  }

  // === STEP 2: Parallel Per-Lecture / Section Agent Harness ===
  const runSectionWorker = async (spec: WorkerSpec) => {
    const { lec, sectionLabel, slides: sectionSlides, target, lecExams } = spec
    const title = lectureTitles[lec.number] ?? lec.titleHint
    const idCounter = getIdCounter(lec.number)
    const sectionSlideSet = new Set(sectionSlides.map((s) => s.slide))
    const localCards: ExportedCard[] = []
    const localDrafts: DraftCard[] = []
    const leftOut = new Map<number, string>()
    const coveredSlides = new Set<number>()
    let workerSpentUsd = 0

    const unaccounted = () =>
      sectionSlides
        .map((s) => s.slide)
        .filter((n) => !coveredSlides.has(n) && !leftOut.has(n))

    const meterLine = (turnsLeft: number) => {
      const rem = unaccounted()
      return `[METER] L${lec.number} [${sectionLabel}] | Valid cards: ${localCards.length}/${target} target | Unaccounted slides (${rem.length}): [${rem.slice(0, 20).join(',')}${rem.length > 20 ? ',...' : ''}] | Turns left: ${turnsLeft} | Worker spend: $${workerSpentUsd.toFixed(3)}`
    }

    const system = [
      `You are an autonomous flashcard author working on Lecture ${lec.number} ("${title}", assigned slides ${sectionLabel}) in ${langHint}.`,
      'Your job: inspect EVERY assigned slide (using read_slides, which returns both slide text and slide PNG images!), check past exam questions (using search_exams), write crisp, non-overlapping atomic flashcards with upsert_cards, mark non-teachable admin/title slides with mark_left_out, and call finish_lecture when done.',
      'Workflow & quality rules:',
      '- Work systematically through slide windows (6-8 slides per read_slides call) -> upsert_cards (8-15 cards per batch) + mark_left_out.',
      '- Call search_exams("") first so you know every past exam angle for this lecture and cover all relevant exam questions accurately.',
      '- VISUAL GROUNDING: Carefully read EVERY slide image attached by read_slides! Extract quantitative chart takeaways, diagram axes/quadrants, framework structures, tables, formulas, and named examples shown inside figures.',
      '- EXAM COMPLETENESS: Write crisp, exam-complete answers (10-16 words covering ALL key clauses, conditions, or mechanisms rather than clipped 4-word stubs) so a student studying the card earns full exam marks.',
      '- CLARITY: Never write vague 1-word open cloze stems where synonyms or sibling items could fit! When a slide lists 3-6 canonical items/steps/methods, test the FULL set with cloze-list instead of an ambiguous name-two (use name-two ONLY when an exam asks for two examples or the prompt constrains which two). Never write dangling references ("each process", "the examples") without naming the concepts in the front. Never write circular why-cards, motivational slogans, or photo-caption trivia.',
      '- Never write cards about course logistics, dates, grading, or guest schedules.',
      '- If upsert_cards rejects any card, fix its exact listed problem on your next turn.',
      '- Call finish_lecture as soon as all assigned slides are accounted for and you reach the target card band.',
      ROLE_GUIDE,
    ].join('\n')

    const initialOutline = lectureOutline(sectionSlides, 140)
    const history: UnifiedMessage[] = [
      {
        role: 'user',
        text: [
          `Begin Lecture ${lec.number}: "${title}", assigned slides ${sectionLabel} (${sectionSlides.length} slides). Target cards: ${target} (acceptable band: ${Math.floor(target * 0.85)}..${Math.ceil(target * 1.15)}).`,
          `Assigned past exam questions for Lecture ${lec.number}: ${lecExams.length} (call search_exams("") to read them).`,
          '',
          'Compact outline of your assigned slides (call read_slides to inspect full text + visuals before writing):',
          initialOutline,
          '',
          meterLine(config.maxTurns),
        ].join('\n'),
      },
    ]

    // Track which history indices contain image payloads so we prune old images (Manus context hygiene!)
    const imageMessageIndices: number[] = []
    let finishedCleanly = false
    let turns = 0

    for (let turn = 0; turn < config.maxTurns; turn++) {
      turns = turn + 1
      const turnsLeft = config.maxTurns - turns

      // Prune stale base64 images older than keepImageTurns to protect token budget & prevent context rot
      while (imageMessageIndices.length > config.keepImageTurns) {
        const oldIdx = imageMessageIndices.shift()!
        const msg = history[oldIdx]
        if (msg && msg.role === 'user') {
          history[oldIdx] = {
            role: 'user',
            text: '[Earlier slide images pruned from context to preserve budget; call read_slides again if you need to re-inspect them.]',
          }
        }
      }

      if (workerSpentUsd >= config.perLectureCapUsd) break

      const turnRes = await llm.completeTools({
        model: config.agentModel,
        tag: `c-agent:L${lec.number}[${sectionLabel}]t${turns}`,
        system,
        messages: history,
        tools: TOOLS,
        effort: config.agentEffort,
        parallelToolCalls: true,
      })
      workerSpentUsd += turnRes.costUsd

      const calls: UnifiedToolCall[] = turnRes.toolCalls
      if (turnRes.text || calls.length > 0) {
        history.push({
          role: 'assistant',
          ...(turnRes.text ? { text: turnRes.text } : {}),
          ...(calls.length > 0 ? { toolCalls: calls } : {}),
        })
      }

      if (calls.length === 0) {
        // Model stopped without calling finish_lecture; nudge once if slides remain
        const rem = unaccounted()
        if (rem.length === 0 && localCards.length >= Math.floor(target * 0.8)) {
          finishedCleanly = true
          break
        }
        history.push({
          role: 'user',
          text: `You stopped without calling finish_lecture. ${meterLine(turnsLeft)}. Continue calling tools or call finish_lecture.`,
        })
        continue
      }

      const pendingImages: ImageInput[] = []

      for (const call of calls) {
        let args: Record<string, unknown> = {}
        try {
          args = JSON.parse(call.argumentsJson) as Record<string, unknown>
        } catch {
          args = {}
        }

        let outputText = ''
        if (call.name === 'read_slides') {
          const pages = (Array.isArray(args.pages) ? args.pages : [])
            .map((n) => Math.round(Number(n)))
            .filter((n) => n >= 1 && n <= lec.slides.length)
            .slice(0, 8)
          // ALWAYS attach slide PNGs so visual charts/diagrams/tables are never skipped (even on small models!)
          const lines: string[] = []
          for (const p of pages) {
            const s = lec.slides[p - 1]!
            lines.push(`[Slide ${s.slide}] ${s.text || '(no text - see attached image)'}`)
            pendingImages.push({
              label: `Picture of Lecture ${lec.number} Slide ${s.slide}:`,
              pngBase64: await readPngBase64(s.pngPath),
              detail: 'auto',
            })
          }
          outputText = `${lines.join('\n') || 'No valid page numbers requested.'}\n${meterLine(turnsLeft)}`
        } else if (call.name === 'search_exams') {
          const query = String(args.query ?? '').trim().toLowerCase()
          const matches =
            query === ''
              ? lecExams
              : standaloneExamQs
                  .filter((q) => q.text.toLowerCase().includes(query))
                  .slice(0, 20)
          outputText =
            matches.length === 0
              ? `No matching past exam questions found for "${query}".\n${meterLine(turnsLeft)}`
              : `${matches.map((q) => `${q.id} (${q.paper}): ${q.text}`).join('\n')}\n${meterLine(turnsLeft)}`
        } else if (call.name === 'search_deck') {
          const query = String(args.query ?? '').trim().toLowerCase()
          const matches = sharedSaved
            .filter(
              (c) =>
                !query ||
                c.concept.toLowerCase().includes(query) ||
                c.question.toLowerCase().includes(query) ||
                c.answer.toLowerCase().includes(query),
            )
            .slice(0, 20)
          outputText =
            matches.length === 0
              ? `No existing cards match "${query}".\n${meterLine(turnsLeft)}`
              : `${matches.map((c) => `${c.id} [L${c.lecture} | ${c.concept}] ${c.question} => ${c.answer}`).join('\n')}\n${meterLine(turnsLeft)}`
        } else if (call.name === 'upsert_cards') {
          const rawList = Array.isArray(args.cards) ? args.cards : []
          const savedIds: string[] = []
          const rejected: { index: number; front: string; problems: string[] }[] = []
          for (let i = 0; i < rawList.length; i++) {
            const parsed = UpsertCardInputSchema.safeParse(rawList[i])
            if (!parsed.success) {
              rejected.push({ index: i, front: '', problems: [z.prettifyError(parsed.error)] })
              continue
            }
            const c = parsed.data
            const draft: DraftCard = {
              lecture: lec.number,
              concept: c.concept,
              slide: c.slide,
              role: c.role,
              front: c.front,
              answers: c.answers,
              labels: c.labels,
              extra: c.extra,
              code: c.code,
              ...(c.is_exam_card ? { exam: { papers: 1, fromSlides: c.from_slides } } : {}),
            }
            const checked = checkCard(draft, course, title, idCounter)
            if (checked.ok && checked.exported) {
              // Quick exact front clash check against local cards
              const normFront = checked.exported.question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
              const dup = localCards.find(
                (x) => x.question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === normFront,
              )
              if (dup) {
                rejected.push({ index: i, front: c.front, problems: [`duplicate question of ${dup.id}`] })
                continue
              }
              localCards.push(checked.exported)
              localDrafts.push(draft)
              sharedSaved.push(checked.exported)
              coveredSlides.add(checked.exported.slide)
              savedIds.push(checked.exported.id)
            } else {
              rejected.push({ index: i, front: c.front, problems: checked.problems })
            }
          }
          outputText = `${JSON.stringify({ saved: savedIds.length, savedIds, rejected })}\n${meterLine(turnsLeft)}`
        } else if (call.name === 'mark_left_out') {
          const slides = (Array.isArray(args.slides) ? args.slides : [])
            .map((n) => Math.round(Number(n)))
            .filter((n) => sectionSlideSet.has(n))
          const reason = String(args.reason ?? 'No testable fact')
          for (const s of slides) leftOut.set(s, reason)
          outputText = `Marked ${slides.length} slides as left out (${reason}).\n${meterLine(turnsLeft)}`
        } else if (call.name === 'finish_lecture') {
          const rem = unaccounted()
          const minCards = Math.floor(target * 0.85)
          const blockers: string[] = []
          if (rem.length > 0) {
            blockers.push(
              `${rem.length} slides are still unaccounted for: [${rem.slice(0, 25).join(',')}]. Read them and either write cards or call mark_left_out.`,
            )
          }
          if (localCards.length < minCards && turnsLeft > 1) {
            blockers.push(
              `Only ${localCards.length} valid cards written so far; minimum for target ${target} is ${minCards}. Add more high-yield cards from dense slides or exam questions.`,
            )
          }
          if (blockers.length === 0) {
            finishedCleanly = true
            outputText = `COMPLETED Lecture ${lec.number} with ${localCards.length} valid cards.`
          } else {
            outputText = `REFUSED finish_lecture:\n- ${blockers.join('\n- ')}\n${meterLine(turnsLeft)}`
          }
        } else {
          outputText = `Unknown tool: ${call.name}`
        }

        history.push({
          role: 'tool_result',
          toolCallId: call.id,
          toolName: call.name,
          content: outputText,
        })
      }

      if (pendingImages.length > 0) {
        imageMessageIndices.push(history.length)
        history.push({
          role: 'user',
          text: 'Inspect the attached slide PNG images carefully before calling upsert_cards.',
          images: pendingImages,
        })
      }

      if (finishedCleanly) break
    }

    workerReports.push({
      lecture: lec.number,
      section: sectionLabel,
      target,
      written: localCards.length,
      turns,
      finishedCleanly,
      unaccountedSlides: unaccounted().length,
      workerCostUsd: Number(workerSpentUsd.toFixed(4)),
    })

    return localDrafts
  }

  const draftsNested = await Promise.all(workerSpecs.map(runSectionWorker))
  const allDrafts = draftsNested.flat()

  // === STEP 2B: Post-Lecture Exam-Gap Sweep (covers uncovered recurring standalone exam questions!) ===
  let examGapAdded = 0
  if (config.enableExamGapSweep && standaloneExamQs.length > 0 && sharedSaved.length > 0) {
    const [cardVecs, examVecs] = await Promise.all([
      llm.embed(
        sharedSaved.map((c) => `${c.question} => ${c.answer}`),
        'c-gap-embed-cards',
        config.embedModel,
      ),
      llm.embed(
        standaloneExamQs.map((q) => q.text),
        'c-gap-embed-exams',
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
        .slice(0, Math.min(45, Math.max(18, Math.ceil(budget * 0.12))))

      const validLectures = new Set(course.lectures.map((l) => l.number))
      const lecSummary = course.lectures
        .map((l) => `L${l.number}: ${lectureTitles[l.number]}`)
        .join(' | ')

      const res = await llm.completeJson(
        {
          model: config.gapModel,
          tag: 'c-gap-sweep',
          effort: 'low',
          system: [
            `You write atomic, high-yield university flashcards in ${langHint} ONLY for uncovered past exam questions that are genuinely answerable from established academic/domain knowledge for this course.`,
            'Rules:',
            '- SKIP any question that belongs to a chapter/topic NOT in the course lectures list, OR requires an unseen exam figure/table/scenario, OR asks about a specific lecture slide photo/anecdote you cannot verify.',
            '- Write at most 1 sharp, exam-complete atomic card per valid uncovered exam question.',
            '- Never duplicate concepts already well-covered; keep answers accurate, concise (8-18 words), and self-contained.',
            ROLE_GUIDE,
          ].join('\n'),
          prompt: [
            `Course lectures: ${lecSummary}`,
            '',
            `Uncovered past exam questions (${families.length} candidates):`,
            ...families.map((f, i) => `${i + 1}. [asked ${f.papers}x] ${f.text}`),
            '',
            'For each valid in-scope question, write 1 atomic card with its matching `lecture` number (from the list above) and `papers` count.',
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

  // Final deterministic pass + cross-lecture semantic dedup (all lecture cards were already validated inline)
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
  const finalCards = trimToBudgetBalanced(gated.kept, Math.ceil(budget * 1.05), slidesByLecture)

  return {
    arch: 'arch-c-agent-harness',
    config,
    courseId: course.id,
    goal,
    cards: finalCards,
    dropped: gated.dropped,
    lectureTitles,
    effort: llm.snapshotEffort(),
    artifacts: {
      workers: workerReports,
      summary: {
        budget,
        examQuestionsStandalone: standaloneExamQs.length,
        rawDrafts: allDrafts.length,
        examGapAdded,
        semanticDedupDropped: gated.semanticDedupDropped,
        finalCards: finalCards.length,
        cleanFinishes: workerReports.filter((w) => w.finishedCleanly).length,
        totalWorkers: workerReports.length,
      },
    },
  }
}
