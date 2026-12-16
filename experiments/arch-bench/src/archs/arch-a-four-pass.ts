/**
 * Architecture A: First-Principles 4-Pass Multimodal + Embedding Graph + Concept-Batched Writer.
 *
 * Pass 1A: 4-6 slide contiguous multimodal windows (all slide PNGs!) -> facts + visual_dep + importance + skip_slides.
 * Pass 1B: Multimodal exam paper reader -> standalone exam questions filtered at birth.
 * Pass 2:  text-embedding-3-small semantic dedup + top-K exam linking + global budget cut + Terra off-slide answers.
 * Pass 3:  Concept-batched visual card writer (always sees PNGs for visual_dep slides + linked exam angles).
 * Pass 4:  Deterministic gate + <=1 visual repair + semantic dedup + targeted decision safety check.
 */

import { z } from 'zod'
import { ask, cardInput, questionInput } from '../../../../packages/engine/src/decide.ts'
import { cosineSimilarity, type ImageInput, type MeteredLLM } from '../llm.ts'
import { readPngBase64 } from '../prep.ts'
import {
  CardOutputSchema,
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
  type Goal,
  type PreppedCourse,
} from '../types.ts'

export interface ArchAConfig {
  windowSize?: number
  readerModel?: string
  graphModel?: string
  offSlideModel?: string
  writerModel?: string
  examModel?: string
  repairModel?: string
  embedModel?: string
  writerEffort?: 'none' | 'low' | 'medium'
  enableVerifier?: boolean
  semanticDedupThreshold?: number
}

const WindowExtractSchema = z.object({
  skip_slides: z.array(z.object({ slide: z.number(), reason: z.string() })),
  facts: z.array(
    z.object({
      concept: z.string(),
      fact: z.string(),
      kind_hint: z.enum([
        'definition',
        'contrast',
        'list',
        'sequence',
        'formula',
        'code',
        'case',
        'diagram',
        'cause',
      ]),
      visual_dep: z.boolean(),
      importance: z.number(),
      slides: z.array(z.number()),
    }),
  ),
})

const MergeClusterSchema = z.object({
  canonical: z.array(
    z.object({
      concept: z.string(),
      fact: z.string(),
      merged_ids: z.array(z.string()),
    }),
  ),
})

const ExamLinkBatchSchema = z.object({
  links: z.array(
    z.object({
      exam_id: z.string(),
      status: z.enum(['on_slide', 'off_slide', 'drop_unanswerable']),
      matched_target_id: z.string(),
      lecture: z.number(),
      concept: z.string(),
    }),
  ),
})

const OffSlideAnswerSchema = z.object({
  standalone: z.boolean(),
  concept: z.string(),
  answer_fact: z.string(),
  kind_hint: z.enum([
    'definition',
    'contrast',
    'list',
    'sequence',
    'formula',
    'code',
    'case',
    'diagram',
    'cause',
  ]),
})

const ConceptCardsSchema = z.object({
  cards: z.array(CardOutputSchema),
})

interface RawFact {
  id: string
  lecture: number
  concept: string
  fact: string
  kindHint: string
  visualDep: boolean
  importance: number
  slides: number[]
}

interface CanonicalTarget {
  id: string
  lecture: number
  concept: string
  fact: string
  kindHint: string
  visualDep: boolean
  importance: number
  slides: number[]
  examPapers: number
  examAngles: string[]
  offSlideExam?: { papers: number; question: string }
}

/** Connected-components clustering via union-find over cosine similarity threshold. */
function clusterByCosine(vectors: number[][], threshold: number, sameGroup?: (i: number, j: number) => boolean): number[][] {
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

export async function runArchA(
  course: PreppedCourse,
  goal: Goal,
  llm: MeteredLLM,
  rawConfig: ArchAConfig = {},
): Promise<ArchResult> {
  const config = {
    windowSize: rawConfig.windowSize ?? 5,
    readerModel: rawConfig.readerModel ?? 'gpt-6-luna',
    graphModel: rawConfig.graphModel ?? 'gpt-6-luna',
    offSlideModel: rawConfig.offSlideModel ?? 'gpt-6.1-terra',
    writerModel: rawConfig.writerModel ?? 'gpt-6.1-terra',
    examModel: rawConfig.examModel ?? rawConfig.readerModel ?? 'gpt-6-luna',
    repairModel: rawConfig.repairModel ?? rawConfig.readerModel ?? 'gpt-6-luna',
    embedModel: rawConfig.embedModel,
    writerEffort: rawConfig.writerEffort ?? ('low' as const),
    enableVerifier: rawConfig.enableVerifier ?? true,
    semanticDedupThreshold: rawConfig.semanticDedupThreshold ?? 0.89,
  }

  const langHint =
    course.language === 'de'
      ? 'German (keep English technical terms where the slides use them)'
      : 'English'

  const lectureTitles: Record<number, string> = Object.fromEntries(
    course.lectures.map((l) => [l.number, l.titleHint]),
  )

  // === PASS 1A + 1B in parallel ===
  const examPromise: Promise<ExtractedExamQuestion[]> =
    course.exams.length > 0
      ? extractExamQuestions(course.exams, llm, config.examModel)
      : Promise.resolve([])

  const skippedSlides: { lecture: number; slide: number; reason: string }[] = []
  const lectureFactsNested = await Promise.all(
    course.lectures.map(async (lec) => {
      const outline = `Lecture ${lec.number}: ${lec.titleHint}\nAll slides outline:\n${lectureOutline(lec.slides, 180)}`
      const windows: typeof lec.slides[] = []
      for (let i = 0; i < lec.slides.length; i += config.windowSize) {
        windows.push(lec.slides.slice(i, i + config.windowSize))
      }
      // Run first window to prime lecture outline prompt cache, then rest in parallel
      const extractWindow = async (win: typeof lec.slides, wIdx: number) => {
        const images: ImageInput[] = await Promise.all(
          win.map(async (s) => ({
            label: `Picture of slide ${s.slide}:`,
            pngBase64: await readPngBase64(s.pngPath),
            detail: 'auto' as const,
          })),
        )
        const slideTexts = win
          .map((s) => `[Slide ${s.slide}] ${s.text || '(no extracted text - inspect image carefully!)'}`)
          .join('\n')
        const res = await llm.completeJson(
          {
            model: config.readerModel,
            tag: `a-p1-read:L${lec.number}w${wIdx}`,
            effort: 'low',
            system: [
              'You extract atomic, exam-testable study facts from university lecture slides.',
              `Write in ${langHint}. Plain text only, no Markdown.`,
            ].join('\n'),
            cachedPrefix: outline,
            images,
            prompt: [
              `Read slides ${win[0]!.slide} to ${win.at(-1)!.slide} carefully (both their text AND their pictures above):`,
              slideTexts,
              '',
              'Extract EVERY distinct, exam-testable fact taught on these slides, INCLUDING facts shown ONLY inside diagrams, charts, frameworks, tables, formulas, or code blocks.',
              '- skip_slides: ONLY pure title, agenda, logistics, grading, reading list, recap-only, or empty divider slides. NEVER skip a slide that contains a chart, graph, diagram, framework, matrix, table, formula, or named case/example!',
              '- Skip motivational slogans or rhetorical teaser questions when writing facts, but DO extract concrete quantitative chart findings, named cases, empirical numbers, and visual diagram takeaways.',
              '- For technical/formal topics (math, SQL, relational algebra, algorithms, normal forms, protocols), preserve exact notation, conditions, equivalence laws, and edge cases verbatim.',
              '- concept: canonical concept name as the slides use it (at most 6 words).',
              '- fact: one self-contained, precise sentence naming the concept (and author/model/formula if shown). For a named list/framework/phases, include ONE comprehensive fact listing all parts together, plus separate facts for parts with detailed mechanisms.',
              '- kind_hint: definition | contrast | list | sequence | formula | code | case | diagram | cause.',
              '- visual_dep: true if a diagram, chart, table, or figure on the slide is needed to understand or verify this fact.',
              '- importance: 3 = core concept/model/formula/distinction, 2 = standard examinable fact/mechanism/case, 1 = minor supporting detail.',
              '- slides: exact slide number(s) in this window where the fact appears.',
            ].join('\n'),
          },
          WindowExtractSchema,
        )
        for (const sk of res.skip_slides) {
          skippedSlides.push({ lecture: lec.number, slide: sk.slide, reason: sk.reason })
        }
        return res.facts
          .filter((f) => f.fact.trim().length > 8)
          .map((f) => ({
            lecture: lec.number,
            concept: f.concept.replace(/\s+/g, ' ').trim(),
            fact: f.fact.replace(/\s+/g, ' ').trim(),
            kindHint: f.kind_hint,
            visualDep: f.visual_dep,
            importance: Math.min(3, Math.max(1, Math.round(f.importance || 2))),
            slides: f.slides.filter((n) => n >= win[0]!.slide && n <= win.at(-1)!.slide),
          }))
      }

      const first = windows.length > 0 ? await extractWindow(windows[0]!, 0) : []
      const rest = await Promise.all(windows.slice(1).map((w, idx) => extractWindow(w, idx + 1)))
      return [...first, ...rest.flat()]
    }),
  )

  const rawFacts: RawFact[] = lectureFactsNested.flat().map((f, i) => ({
    id: `F${i + 1}`,
    ...f,
    slides: f.slides.length > 0 ? [...new Set(f.slides)].sort((a, b) => a - b) : [1],
  }))
  const allExamQs = await examPromise
  const standaloneExamQs = allExamQs.filter((q) => q.standalone)

  // === PASS 2A: Embed all facts + standalone exam questions ===
  const factTexts = rawFacts.map((f) => `${f.concept}: ${f.fact}`)
  const examTexts = standaloneExamQs.map((q) => q.text)
  const allVecs = await llm.embed([...factTexts, ...examTexts], 'a-p2-embed', config.embedModel)
  const factVecs = allVecs.slice(0, rawFacts.length)
  const examVecs = allVecs.slice(rawFacts.length)

  // Semantic dedup clusters across entire course (cosine >= 0.85)
  const dupClusters = clusterByCosine(factVecs, 0.85)
  const targets: CanonicalTarget[] = []
  const targetVecs: number[][] = []

  const multiClusters = dupClusters.filter((c) => c.length > 1)
  const singleClusters = dupClusters.filter((c) => c.length === 1)

  for (const [idx] of singleClusters) {
    const f = rawFacts[idx!]!
    targets.push({
      id: `T${targets.length + 1}`,
      lecture: f.lecture,
      concept: f.concept,
      fact: f.fact,
      kindHint: f.kindHint,
      visualDep: f.visualDep,
      importance: f.importance,
      slides: f.slides,
      examPapers: 0,
      examAngles: [],
    })
    targetVecs.push(factVecs[idx!]!)
  }

  // Merge multi-fact clusters in parallel batches of up to 8 clusters
  const mergedResults = await Promise.all(
    multiClusters.map(async (indices, cIdx) => {
      const members = indices.map((i) => rawFacts[i]!)
      // Cap huge accidental clusters at 12 members
      if (members.length <= 12) {
        try {
          const res = await llm.completeJson(
            {
              model: config.graphModel,
              tag: `a-p2-merge:${cIdx}`,
              effort: 'low',
              system:
                'Merge duplicate facts that test the exact same knowledge into one clearest, fullest fact. Keep genuinely distinct facts separate.',
              prompt: [
                'Candidate similar facts:',
                ...members.map((m) => `- ${m.id} (L${m.lecture} s${m.slides.join(',')} | ${m.concept}): ${m.fact}`),
                '',
                'Return canonical facts. Every input ID should appear in merged_ids of one canonical fact.',
              ].join('\n'),
            },
            MergeClusterSchema,
          )
          const byId = new Map(members.map((m, k) => [m.id, { m, vec: factVecs[indices[k]!]! }]))
          const out: { target: Omit<CanonicalTarget, 'id'>; vec: number[] }[] = []
          for (const c of res.canonical) {
            const matched = c.merged_ids.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => !!x)
            const lead = matched[0]?.m ?? members[0]!
            const leadVec = matched[0]?.vec ?? factVecs[indices[0]!]!
            const primaryLec = Math.min(...(matched.length ? matched.map((x) => x.m.lecture) : [lead.lecture]))
            const sameLecSlides = (matched.length ? matched : [{ m: lead }])
              .filter((x) => x.m.lecture === primaryLec)
              .flatMap((x) => x.m.slides)
            out.push({
              target: {
                lecture: primaryLec,
                concept: c.concept.trim() || lead.concept,
                fact: c.fact.trim() || lead.fact,
                kindHint: lead.kindHint,
                visualDep: matched.some((x) => x.m.visualDep),
                importance: Math.max(...(matched.length ? matched.map((x) => x.m.importance) : [lead.importance])),
                slides: [...new Set(sameLecSlides.length ? sameLecSlides : lead.slides)].sort((a, b) => a - b),
                examPapers: 0,
                examAngles: [],
              },
              vec: leadVec,
            })
          }
          if (out.length > 0) return out
        } catch {
          // Fallback: keep longest member
        }
      }
      const bestIdx = indices.reduce((best, cur) =>
        rawFacts[cur]!.fact.length > rawFacts[best]!.fact.length ? cur : best,
      )
      const f = rawFacts[bestIdx]!
      return [
        {
          target: {
            lecture: f.lecture,
            concept: f.concept,
            fact: f.fact,
            kindHint: f.kindHint,
            visualDep: indices.some((i) => rawFacts[i]!.visualDep),
            importance: Math.max(...indices.map((i) => rawFacts[i]!.importance)),
            slides: f.slides,
            examPapers: 0,
            examAngles: [],
          },
          vec: factVecs[bestIdx]!,
        },
      ]
    }),
  )

  for (const group of mergedResults) {
    for (const item of group) {
      targets.push({ id: `T${targets.length + 1}`, ...item.target })
      targetVecs.push(item.vec)
    }
  }

  // === PASS 2B: Cluster exam questions & link to nearest canonical slide targets ===
  const examClusters = clusterByCosine(examVecs, 0.87)
  const examFamilies = examClusters.map((indices, i) => {
    const qs = indices.map((idx) => standaloneExamQs[idx]!)
    const papers = new Set(qs.map((q) => q.paper)).size
    // Pick longest/clearest wording
    const best = [...qs].sort((a, b) => b.text.length - a.text.length)[0]!
    return {
      id: `EF${i + 1}`,
      question: best.text,
      papers,
      vec: examVecs[indices[0]!]!,
    }
  })

  const offSlideCandidates: {
    id: string
    question: string
    papers: number
    lecture: number
    concept: string
  }[] = []

  const lectureSummaryList = course.lectures
    .map((l) => `L${l.number}: ${l.titleHint}`)
    .join('; ')

  const EXAM_LINK_BATCH = 8
  const linkBatches: typeof examFamilies[] = []
  for (let i = 0; i < examFamilies.length; i += EXAM_LINK_BATCH) {
    linkBatches.push(examFamilies.slice(i, i + EXAM_LINK_BATCH))
  }

  const targetById = new Map(targets.map((t) => [t.id, t]))
  const validLectures = new Set(course.lectures.map((l) => l.number))

  await Promise.all(
    linkBatches.map(async (batch, bIdx) => {
      const itemsText = batch
        .map((ef) => {
          const top = targets
            .map((t, idx) => ({ t, sim: cosineSimilarity(ef.vec, targetVecs[idx]!) }))
            .sort((a, b) => b.sim - a.sim)
            .slice(0, 5)
          return [
            `${ef.id} (asked in ${ef.papers} paper(s)): ${ef.question}`,
            '  Nearest slide facts:',
            ...top.map(
              (x) => `    ${x.t.id} [L${x.t.lecture} | ${x.t.concept}] (sim ${x.sim.toFixed(2)}): ${x.t.fact}`,
            ),
          ].join('\n')
        })
        .join('\n\n')

      const res = await llm.completeJson(
        {
          model: config.graphModel,
          tag: `a-p2-examlink:${bIdx}`,
          effort: 'low',
          system: [
            'You link university past exam questions to slide facts, or mark them as off-slide gaps.',
            'Only classify as on_slide if one of the listed slide facts actually contains the answer to the exam question.',
            'Classify as off_slide if the question is relevant to one of the lectures and standalone, but none of the listed slide facts answers it.',
            'Classify as drop_unanswerable if the question requires an unseen exam figure/table/scenario or belongs to no lecture in this course.',
          ].join('\n'),
          prompt: [
            `Lectures in this course: ${lectureSummaryList}`,
            '',
            itemsText,
            '',
            'For each exam_id return: status (on_slide | off_slide | drop_unanswerable), matched_target_id (exact T-id if on_slide, else ""), lecture (lecture number from list above, or 0 if none), concept (short concept name).',
          ].join('\n'),
        },
        ExamLinkBatchSchema,
      )

      for (const link of res.links) {
        const ef = batch.find((e) => e.id === link.exam_id)
        if (!ef) continue
        if (link.status === 'on_slide') {
          const t = targetById.get(link.matched_target_id)
          if (t) {
            t.examPapers += ef.papers
            t.examAngles.push(`${ef.question} (${ef.papers}x)`)
          }
        } else if (link.status === 'off_slide' && validLectures.has(link.lecture)) {
          offSlideCandidates.push({
            id: ef.id,
            question: ef.question,
            papers: ef.papers,
            lecture: link.lecture,
            concept: link.concept.trim() || 'Exam Topic',
          })
        }
      }
    }),
  )

  // === Pure Code Global Budget Cut ===
  const budget = Math.ceil(GOAL_DENSITY[goal] * course.totalSlides)
  // Build unified candidate list (slide targets + off-slide exam candidates)
  type RankedEntry =
    | { kind: 'slide'; target: CanonicalTarget; score: number }
    | { kind: 'off_slide'; off: (typeof offSlideCandidates)[number]; score: number }

  const ranked: RankedEntry[] = [
    ...targets.map((target) => ({
      kind: 'slide' as const,
      target,
      score:
        target.examPapers * 100 +
        target.importance * 10 +
        (target.visualDep ? 1.5 : 0) -
        target.lecture * 0.01,
    })),
    ...offSlideCandidates.map((off) => ({
      kind: 'off_slide' as const,
      off,
      score: off.papers * 100 + 25 - off.lecture * 0.01,
    })),
  ].sort((a, b) => b.score - a.score)

  // Reserve slight ~8% headroom before validator/dedup drops
  const selected = ranked.slice(0, Math.ceil(budget * 1.05))
  const survivingSlideTargets = selected
    .filter((e): e is Extract<RankedEntry, { kind: 'slide' }> => e.kind === 'slide')
    .map((e) => e.target)
  const survivingOffSlide = selected
    .filter((e): e is Extract<RankedEntry, { kind: 'off_slide' }> => e.kind === 'off_slide')
    .map((e) => e.off)

  // === PASS 2C: Grounded Off-Slide Answers on stronger model (ONLY for surviving off-slide targets!) ===
  const offSlideTargets: CanonicalTarget[] = []
  await Promise.all(
    survivingOffSlide.map(async (off) => {
      const lec = course.lectures.find((l) => l.number === off.lecture)!
      const lecContext = lectureOutline(lec.slides, 250)
      const res = await llm.completeJson(
        {
          model: config.offSlideModel,
          tag: `a-p2-offslide:${off.id}`,
          effort: 'low',
          system: [
            'You answer a university past exam question accurately using subject expertise grounded in the lecture terminology.',
            `Write in ${langHint}. Plain text only.`,
          ].join('\n'),
          cachedPrefix: `Lecture ${lec.number} (${lec.titleHint}) context:\n${lecContext}`,
          prompt: [
            `Past exam question (asked ${off.papers}x): ${off.question}`,
            `Concept area: ${off.concept}`,
            '',
            'If this question cannot be answered unambiguously from established academic/domain knowledge (for example, if it depends on an unseen exam diagram/table/options/scenario OR a course-specific lecture anecdote, quote, or slide photo trivia), set standalone=false and answer_fact="". Never guess!',
            'Otherwise set standalone=true and write a crisp, accurate 1-2 sentence answer_fact that stands on its own and names the concept.',
          ].join('\n'),
        },
        OffSlideAnswerSchema,
      )
      if (!res.standalone || !res.answer_fact.trim()) return
      offSlideTargets.push({
        id: `OS_${off.id}`,
        lecture: off.lecture,
        concept: res.concept.trim() || off.concept,
        fact: res.answer_fact.trim(),
        kindHint: res.kind_hint,
        visualDep: false,
        importance: 3,
        slides: [1],
        examPapers: off.papers,
        examAngles: [`${off.question} (${off.papers}x)`],
        offSlideExam: { papers: off.papers, question: off.question },
      })
    }),
  )

  const allSurviving = [...survivingSlideTargets, ...offSlideTargets]

  // === PASS 3: Lecture-Clustered Concept-Batched Visually-Grounded Card Authoring ===
  // Group targets within each lecture in slide order into ~6-target batches (cuts ~600 1-card calls down to ~105 coherent calls!)
  const byLecture = new Map<number, CanonicalTarget[]>()
  for (const t of allSurviving) {
    const list = byLecture.get(t.lecture) ?? []
    list.push(t)
    byLecture.set(t.lecture, list)
  }

  const conceptBatches: { lecture: number; concept: string; targets: CanonicalTarget[] }[] = []
  const BATCH_SIZE = 6
  for (const [lecNum, list] of byLecture.entries()) {
    list.sort((a, b) => (a.slides[0] ?? 1) - (b.slides[0] ?? 1) || a.concept.localeCompare(b.concept))
    for (let i = 0; i < list.length; i += BATCH_SIZE) {
      const slice = list.slice(i, i + BATCH_SIZE)
      const uniqueConcepts = [...new Set(slice.map((t) => t.concept))]
      conceptBatches.push({
        lecture: lecNum,
        concept: uniqueConcepts.slice(0, 3).join(' / '),
        targets: slice,
      })
    }
  }

  const draftCardsNested = await Promise.all(
    conceptBatches.map(async (batch, bIdx) => {
      const lec = course.lectures.find((l) => l.number === batch.lecture)!
      const neededSlides = new Set<number>()
      const visualSlides = new Set<number>()
      for (const t of batch.targets) {
        for (const s of t.slides) {
          neededSlides.add(s)
          const asset = lec.slides[s - 1]
          if (t.visualDep || asset?.lowText) visualSlides.add(s)
        }
      }
      const slideContext = [...neededSlides]
        .sort((a, b) => a - b)
        .map((s) => `[Slide ${s}] ${lec.slides[s - 1]?.text ?? ''}`)
        .join('\n')
      const pngSlides = [...visualSlides].sort((a, b) => a - b).slice(0, 6)
      const images: ImageInput[] = await Promise.all(
        pngSlides.map(async (s) => ({
          label: `Picture of slide ${s}:`,
          pngBase64: await readPngBase64(lec.slides[s - 1]!.pngPath),
          detail: 'auto' as const,
        })),
      )

      const targetLines = batch.targets
        .map((t, idx) => {
          const examNote =
            t.examAngles.length > 0
              ? `\n   PAST EXAM ANGLES (match this angle/phrasing!): ${t.examAngles.slice(0, 3).join(' | ')}`
              : ''
          const offNote = t.offSlideExam ? ' [OFF-SLIDE EXAM FACT]' : ''
          return `${idx + 1}. [slide ${t.slides[0]!} | hint: ${t.kindHint}${offNote}] ${t.fact}${examNote}`
        })
        .join('\n')

      const res = await llm.completeJson(
        {
          model: config.writerModel,
          tag: `a-p3-write:L${lec.number}b${bIdx}`,
          effort: config.writerEffort,
          system: [
            'You author sharp, atomic, exam-ready university flashcards grounded in the provided slides and pictures.',
            'Write at most ONE card per target fact below (skip any target that is purely a motivational slogan, tautology, or arbitrary demo trivia; never write duplicates).',
            'Quality rules:',
            '- Never write circular Q&As where the answer merely restates the question.',
            '- Always name the specific model, author, framework, or condition in the front so the card is 100% unambiguous on its own.',
            '- When a slide lists 3-6 canonical items/steps/factors, test the full set via cloze-list instead of an ambiguous name-two.',
            '- Never guess facts not supported by the slide text, slide picture, or established academic theory for an [OFF-SLIDE EXAM FACT].',
            '- Prefer mechanism/why, contrast, formula/rule, or exact list phrasing; keep answers exam-complete (covering all key conditions/clauses in 8-18 concise words).',
            ROLE_GUIDE,
          ].join('\n\n'),
          images,
          prompt: [
            `Lecture ${lec.number}: ${lec.titleHint}`,
            `Concept: ${batch.concept}`,
            '',
            'Relevant slides:',
            slideContext,
            '',
            `Targets to turn into ${batch.targets.length} atomic cards (1 card per target, in order):`,
            targetLines,
          ].join('\n'),
        },
        ConceptCardsSchema,
      )

      return res.cards.map((c, idx): DraftCard => {
        const matchedTarget = batch.targets[idx] ?? batch.targets[0]!
        return {
          ...c,
          lecture: batch.lecture,
          concept: c.concept.trim() || batch.concept,
          slide: matchedTarget.slides[0] ?? c.slide,
          ...(matchedTarget.examPapers > 0
            ? {
                exam: {
                  papers: matchedTarget.examPapers,
                  fromSlides: !matchedTarget.offSlideExam,
                },
              }
            : {}),
        }
      })
    }),
  )

  const rawDrafts = draftCardsNested.flat()

  // === PASS 4: Deterministic Gate + <=1 Visual Repair + Semantic Dedup ===
  const gated = await gateAndRepairCards({
    drafts: rawDrafts,
    course,
    lectureTitles,
    llm,
    repairModel: config.repairModel,
    embedModel: config.embedModel,
    semanticDedupThreshold: config.semanticDedupThreshold,
  })

  // Optional targeted fresh-context decision verifier (ONLY high-risk cards, NOT blanket 3,200 calls!)
  let finalCards = gated.kept
  let verifierDropped = 0
  if (config.enableVerifier && finalCards.length > 0) {
    const toCheckOrg = finalCards.filter((c) => !c.exam && c.slide <= 4)
    const toCheckExam = finalCards.filter((c) => c.exam && !c.exam.fromSlides && c.role !== 'cloze-list')
    const dropIds = new Set<string>()

    await Promise.all([
      ...toCheckOrg.map(async (c) => {
        const [p] = await llm.decidePredicates({
          tag: 'a-p4-verify-org',
          context: cardInput(c.question, c.answer),
          statements: [ask.organisation().type === 'predicate' ? (ask.organisation() as { statement: string }).statement : ''],
        })
        if ((p ?? 0) >= 0.35) dropIds.add(c.id)
      }),
      ...toCheckExam.map(async (c) => {
        const [p] = await llm.decidePredicates({
          tag: 'a-p4-verify-exam',
          context: questionInput(c.role, c.question),
          statements: [
            ask.needsExamContext().type === 'predicate'
              ? (ask.needsExamContext() as { statement: string }).statement
              : '',
          ],
        })
        if ((p ?? 0) >= 0.30) dropIds.add(c.id)
      }),
    ])

    if (dropIds.size > 0) {
      for (const c of finalCards) {
        if (dropIds.has(c.id)) {
          verifierDropped++
          gated.dropped.push({
            concept: c.concept,
            role: c.role,
            front: c.front,
            problems: ['targeted fresh verifier drop'],
          })
        }
      }
      finalCards = finalCards.filter((c) => !dropIds.has(c.id))
    }
  }

  // Final lecture-balanced budget clamp if slightly above budget
  const slidesByLecture = new Map(course.lectures.map((l) => [l.number, l.slides.length]))
  finalCards = trimToBudgetBalanced(finalCards, budget, slidesByLecture)

  return {
    arch: 'arch-a-four-pass',
    config,
    courseId: course.id,
    goal,
    cards: finalCards,
    dropped: gated.dropped,
    lectureTitles,
    effort: llm.snapshotEffort(),
    artifacts: {
      pass1_summary: {
        rawFacts: rawFacts.length,
        skippedSlides: skippedSlides.length,
        examQuestionsTotal: allExamQs.length,
        examQuestionsStandalone: standaloneExamQs.length,
      },
      pass2_summary: {
        canonicalTargets: targets.length,
        multiClustersMerged: multiClusters.length,
        examFamilies: examFamilies.length,
        offSlideCandidates: offSlideCandidates.length,
        offSlideAnswered: offSlideTargets.length,
        budget,
      },
      pass4_summary: {
        rawDrafts: rawDrafts.length,
        repairedCount: gated.repairedCount,
        semanticDedupDropped: gated.semanticDedupDropped,
        verifierDropped,
        finalCards: finalCards.length,
      },
    },
  }
}
