/**
 * Universal automated benchmark judge for B1, B1-test, B2, B3 (rubric pair judging)
 * and B4 (precision & round-trip judging) using any configured model.
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { VERDICTS } from '../../../../packages/engine/eval/bench/score.ts'
import type { MeteredLLM } from '../llm.ts'
import { preparePrecisionBatches, scorePrecisionRun, type JudgePrecisionReport } from './b4-precision.ts'
import { prepareRubricBatches, scoreRubricRun, type RubricReport } from './rubrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

const DEFAULT_PAIR_GUIDE = [
  'You are a strict exam grader checking whether a flashcard teaches the exact knowledge required by a past-exam marking point.',
  'For EVERY (point, card) pair in the input array, assign exactly one verdict:',
  '- "same": A student who knows this card (both question and answer) has the complete knowledge required to earn full marks for `knows` on `asks`. Minor paraphrasing or different examples are fine if the substantive rule/definition/list matches completely.',
  '- "partial": The card covers the right topic or only part of a multi-part marking point, misses an essential condition/clause, or gives less specific detail than `knows` requires.',
  '- "no": The card tests a different fact, misses the point asked by `asks`, is contradicted, or would not earn marks for this point.',
  'Rules:',
  '- Copy `point` and `card` strings VERBATIM from the input (do not rename or abbreviate IDs).',
  '- Return a verdict for EVERY single (point, card) pair in the batch.',
].join('\n')

const PAIR_GUIDE_CANDIDATES = [
  '/Users/stef/Projects/study-tools/lectern/packages/engine/eval/bench/JUDGE-PAIRS.md',
  join(HERE, '../../../../packages/engine/eval/bench/JUDGE-PAIRS.md'),
]

async function loadPairGuide(): Promise<string> {
  for (const p of PAIR_GUIDE_CANDIDATES) {
    if (existsSync(p)) {
      try {
        return await readFile(p, 'utf8')
      } catch {
        // try next
      }
    }
  }
  return DEFAULT_PAIR_GUIDE
}

async function loadPrecisionGuide(): Promise<string> {
  try {
    return await readFile(join(HERE, 'PRECISION-JUDGE.md'), 'utf8')
  } catch {
    return 'Grade each flashcard for clarity (clear|ambiguous|unclear|wrong) and defect (none|hallucination|admin|needs_exam_context|trivial).'
  }
}

const PairJudgeResponseSchema = z.object({
  verdicts: z.array(
    z.object({
      point: z.string(),
      card: z.string(),
      verdict: z.enum(VERDICTS),
    }),
  ),
})

const PrecisionJudgeResponseSchema = z.object({
  verdicts: z.array(
    z.object({
      id: z.string(),
      clarity: z.enum(['clear', 'ambiguous', 'unclear', 'wrong']),
      defect: z.enum(['none', 'hallucination', 'admin', 'needs_exam_context', 'trivial']),
      note: z.string(),
    }),
  ),
})

interface RawPairBatchEntry {
  point: string
  asks: string
  knows: string
  cards: { id: string; question: string; answer: string }[]
}

interface ExpectedPair {
  point: string
  card: string
  asks: string
  knows: string
  question: string
  answer: string
}

function pairKey(point: string, card: string): string {
  return `${point}\0${card}`
}

export async function runRubricJudge(params: {
  rubricPath: string
  runDir: string
  subDirName: string
  llm: MeteredLLM
  judgeModel: string
  batchSize?: number
  force?: boolean
}): Promise<RubricReport> {
  const { rubricPath, runDir, subDirName, llm, judgeModel, batchSize = 20, force = false } = params
  const prep = await prepareRubricBatches({
    rubricPath,
    runDir,
    subDirName,
    batchSize,
  })

  if (prep.openPairs === 0) {
    return scoreRubricRun({ rubricPath, runDir, subDirName })
  }

  const guide = await loadPairGuide()
  const evalDir = join(runDir, subDirName)
  const pairsDir = join(evalDir, 'pairs')
  const verdictsDir = join(evalDir, 'verdicts')

  const batchFiles = (await readdir(pairsDir)).filter((f) => f.endsWith('.json')).sort()

  await Promise.all(
    batchFiles.map(async (fileName) => {
      const outPath = join(verdictsDir, fileName)
      if (!force && existsSync(outPath)) return

      const rawText = await readFile(join(pairsDir, fileName), 'utf8')
      const batch = JSON.parse(rawText) as RawPairBatchEntry[]
      const expected: ExpectedPair[] = []
      const expectedByKey = new Map<string, ExpectedPair>()
      const expectedCardsForPoint = new Map<string, string[]>()

      for (const item of batch) {
        const list = expectedCardsForPoint.get(item.point) ?? []
        for (const c of item.cards) {
          const ep: ExpectedPair = {
            point: item.point,
            card: c.id,
            asks: item.asks,
            knows: item.knows,
            question: c.question,
            answer: c.answer,
          }
          expected.push(ep)
          expectedByKey.set(pairKey(ep.point, ep.card), ep)
          list.push(c.id)
        }
        expectedCardsForPoint.set(item.point, list)
      }

      if (expected.length === 0) {
        await writeFile(outPath, '[]\n')
        return
      }

      const verdictMap = new Map<string, z.infer<typeof PairJudgeResponseSchema>['verdicts'][number]>()

      const ingestResponse = (rows: z.infer<typeof PairJudgeResponseSchema>['verdicts']) => {
        for (const row of rows) {
          const pt = row.point.trim()
          const cardTrim = row.card.trim()
          const exactKey = pairKey(pt, cardTrim)
          if (expectedByKey.has(exactKey)) {
            verdictMap.set(exactKey, { point: pt, card: cardTrim, verdict: row.verdict })
            continue
          }
          // Snap minor case/whitespace drift if unique match exists under the point
          const cands = expectedCardsForPoint.get(pt) ?? []
          const snapped = cands.find((c) => c.toLowerCase() === cardTrim.toLowerCase())
          if (snapped) {
            verdictMap.set(pairKey(pt, snapped), { point: pt, card: snapped, verdict: row.verdict })
          }
        }
      }

      const res1 = await llm.completeJson(
        {
          model: judgeModel,
          tag: `judge-${subDirName}:${fileName}`,
          effort: 'low',
          system: [
            guide,
            'Return JSON with `verdicts`: [{ point, card, verdict }]. Copy `point` and `card` strings verbatim.',
          ].join('\n\n'),
          prompt: `Judge EVERY (point, card) pair below (${expected.length} pairs total):\n\n${rawText}`,
        },
        PairJudgeResponseSchema,
      )
      ingestResponse(res1.verdicts)

      // Retry missing pairs once if judge skipped or mistyped any ID
      const missing = expected.filter((ep) => !verdictMap.has(pairKey(ep.point, ep.card)))
      if (missing.length > 0) {
        const retryPayload = missing.map((m) => ({
          point: m.point,
          asks: m.asks,
          knows: m.knows,
          cards: [{ id: m.card, question: m.question, answer: m.answer }],
        }))
        const res2 = await llm.completeJson(
          {
            model: judgeModel,
            tag: `judge-${subDirName}:${fileName}:retry`,
            effort: 'low',
            system: `${guide}\nReturn verdicts ONLY for the exact (point, card) pairs below.`,
            prompt: `Missing pairs (${missing.length}):\n\n${JSON.stringify(retryPayload, null, 1)}`,
          },
          PairJudgeResponseSchema,
        )
        ingestResponse(res2.verdicts)
      }

      const stillMissing = expected.filter((ep) => !verdictMap.has(pairKey(ep.point, ep.card)))
      if (stillMissing.length > 0) {
        console.warn(
          `[judge] Warning: ${stillMissing.length} pairs still missing in ${subDirName}/${fileName} after retry; defaulting to "no".`,
        )
        for (const m of stillMissing) {
          verdictMap.set(pairKey(m.point, m.card), {
            point: m.point,
            card: m.card,
            verdict: 'no',
          })
        }
      }

      const ordered = expected.map((ep) => verdictMap.get(pairKey(ep.point, ep.card))!)
      await writeFile(outPath, `${JSON.stringify(ordered, null, 2)}\n`)
    }),
  )

  return scoreRubricRun({ rubricPath, runDir, subDirName })
}

export async function runPrecisionJudge(params: {
  runDir: string
  llm: MeteredLLM
  judgeModel: string
  sampleSize?: number
  batchSize?: number
  force?: boolean
}): Promise<JudgePrecisionReport> {
  const { runDir, llm, judgeModel, sampleSize = 60, batchSize = 20, force = false } = params
  await preparePrecisionBatches(runDir, sampleSize, batchSize)

  const guide = await loadPrecisionGuide()
  const outDir = join(runDir, 'b4-precision')
  const batchesDir = join(outDir, 'batches')
  const verdictsDir = join(outDir, 'verdicts')

  const batchFiles = (await readdir(batchesDir)).filter((f) => f.endsWith('.json')).sort()

  await Promise.all(
    batchFiles.map(async (fileName) => {
      const outPath = join(verdictsDir, fileName)
      if (!force && existsSync(outPath)) return

      const rawText = await readFile(join(batchesDir, fileName), 'utf8')
      const batch = JSON.parse(rawText) as { id: string }[]
      const expectedIds = batch.map((b) => b.id)
      const byId = new Map<string, z.infer<typeof PrecisionJudgeResponseSchema>['verdicts'][number]>()

      const ingest = (rows: z.infer<typeof PrecisionJudgeResponseSchema>['verdicts']) => {
        for (const r of rows) {
          const id = r.id.trim()
          const match = expectedIds.find((e) => e === id || e.toLowerCase() === id.toLowerCase())
          if (match) byId.set(match, { ...r, id: match })
        }
      }

      const res1 = await llm.completeJson(
        {
          model: judgeModel,
          tag: `judge-b4:${fileName}`,
          effort: 'low',
          system: [
            guide,
            'Return JSON object with `verdicts`: [{ id, clarity, defect, note }]. Copy every `id` verbatim.',
          ].join('\n\n'),
          prompt: `Evaluate ALL ${expectedIds.length} flashcards below:\n\n${rawText}`,
        },
        PrecisionJudgeResponseSchema,
      )
      ingest(res1.verdicts)

      const missingIds = expectedIds.filter((id) => !byId.has(id))
      if (missingIds.length > 0) {
        const missingBatch = batch.filter((b) => missingIds.includes(b.id))
        const res2 = await llm.completeJson(
          {
            model: judgeModel,
            tag: `judge-b4:${fileName}:retry`,
            effort: 'low',
            system: guide,
            prompt: `Evaluate the missing ${missingBatch.length} cards:\n\n${JSON.stringify(missingBatch, null, 1)}`,
          },
          PrecisionJudgeResponseSchema,
        )
        ingest(res2.verdicts)
      }

      for (const id of expectedIds) {
        if (!byId.has(id)) {
          byId.set(id, { id, clarity: 'unclear', defect: 'none', note: 'judge omitted card' })
        }
      }

      const ordered = expectedIds.map((id) => byId.get(id)!)
      await writeFile(outPath, `${JSON.stringify(ordered, null, 2)}\n`)
    }),
  )

  return scorePrecisionRun(runDir)
}
