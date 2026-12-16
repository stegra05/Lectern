/**
 * B4: Precision, Grounding, Studyability (Round-Trip) & Semantic Deduplication Benchmark.
 *
 * Part A (automated, ~$0.001): deterministic hard-rule pass rate + full-deck embedding duplicate rate.
 * Part B (fresh-context judge batches, 60 stratified cards/run): round-trip clarity + defect audit.
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { ROLE_SPECS, type Draft } from '../../../../packages/engine/src/cards/roles.ts'
import {
  leansOnSlides,
  saysNothing,
  validateDraft,
} from '../../../../packages/engine/src/cards/validate.ts'
import { cosineSimilarity, type MeteredLLM } from '../llm.ts'
import type { ExportedCard } from '../types.ts'

export interface AutomatedPrecisionReport {
  totalCards: number
  hardRulePassRate: number
  hardRuleFailCount: number
  semanticDupRate88: number
  semanticDupRate92: number
  redundantCards88: number
  redundantCards92: number
  topDuplicatePairs: { a: string; b: string; sim: number; qA: string; qB: string }[]
  roleDistribution: Record<string, number>
}

function parseSlidesTxt(raw: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of raw.split('\n')) {
    const m = /^\[(\d+)\.(\d+)\]\s*(.*)$/.exec(line)
    if (m) map.set(`${Number(m[1])}.${Number(m[2])}`, m[3]!.trim())
  }
  return map
}

export async function runAutomatedPrecision(
  runDir: string,
  llm: MeteredLLM,
): Promise<AutomatedPrecisionReport> {
  const cards = JSON.parse(await readFile(join(runDir, 'cards.json'), 'utf8')) as (Partial<ExportedCard> & {
    id: string
    question: string
    answer: string
    role?: string
    slide?: number
    lecture?: number
  })[]
  const slidesTxt = await readFile(join(runDir, 'slides.txt'), 'utf8')
  const slideMap = parseSlidesTxt(slidesTxt)

  let hardRulePass = 0
  const roleDistribution: Record<string, number> = {}
  for (const c of cards) {
    const r = c.role ?? 'definition'
    roleDistribution[r] = (roleDistribution[r] ?? 0) + 1
    if (c.front && c.answers && c.role && c.role in ROLE_SPECS) {
      const draft: Draft = {
        concept: c.concept ?? 'Concept',
        role: c.role,
        slide: c.slide ?? 1,
        front: c.front,
        answers: c.answers,
        labels: c.labels ?? [],
        extra: c.extra ?? '',
        code: c.code ?? '',
      }
      const lecNum = c.lecture ?? (Number(/^(\d+)-/.exec(c.id)?.[1]) || 1)
      const probs = validateDraft(draft, {
        slides: [draft.slide],
        slideText: (s) => slideMap.get(`${lecNum}.${s}`),
        seenAsImage: () => true,
      })
      const extraProbs = probs.length === 0 ? [...leansOnSlides(draft), ...saysNothing(draft)] : []
      if (probs.length === 0 && extraProbs.length === 0) hardRulePass++
    } else {
      // Baseline v3 cards.json only has {id, role, slide, question, answer}; count words & basic sanity
      const qWords = c.question.trim().split(/\s+/).length
      const aWords = c.answer.trim().split(/\s+/).length
      if (qWords <= 45 && aWords <= 35 && c.question.trim().length > 3 && c.answer.trim().length > 0) {
        hardRulePass++
      }
    }
  }

  // Full-deck semantic duplicate detection via embeddings
  const texts = cards.map((c) => `${c.question} => ${c.answer}`)
  const vecs = await llm.embed(texts, 'b4-semdup')
  const redundant88 = new Set<number>()
  const redundant92 = new Set<number>()
  const pairs: { a: string; b: string; sim: number; qA: string; qB: string }[] = []

  for (let i = 0; i < cards.length; i++) {
    const vi = vecs[i]!
    for (let j = i + 1; j < cards.length; j++) {
      const sim = cosineSimilarity(vi, vecs[j]!)
      if (sim >= 0.88) {
        redundant88.add(j)
        if (sim >= 0.92) redundant92.add(j)
        if (pairs.length < 30 || sim > (pairs.at(-1)?.sim ?? 0)) {
          pairs.push({
            a: cards[i]!.id,
            b: cards[j]!.id,
            sim: Number(sim.toFixed(4)),
            qA: cards[i]!.question.slice(0, 90),
            qB: cards[j]!.question.slice(0, 90),
          })
          pairs.sort((x, y) => y.sim - x.sim)
          if (pairs.length > 20) pairs.length = 20
        }
      }
    }
  }

  const report: AutomatedPrecisionReport = {
    totalCards: cards.length,
    hardRulePassRate: cards.length ? hardRulePass / cards.length : 1,
    hardRuleFailCount: cards.length - hardRulePass,
    semanticDupRate88: cards.length ? redundant88.size / cards.length : 0,
    semanticDupRate92: cards.length ? redundant92.size / cards.length : 0,
    redundantCards88: redundant88.size,
    redundantCards92: redundant92.size,
    topDuplicatePairs: pairs.slice(0, 10),
    roleDistribution,
  }
  const outDir = join(runDir, 'b4-precision')
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, 'auto.json'), `${JSON.stringify(report, null, 2)}\n`)
  return report
}

/** Deterministically draw 60 stratified cards and write batches for fresh-context flash precision & round-trip judging. */
export async function preparePrecisionBatches(
  runDir: string,
  sampleSize = 60,
  batchSize = 30,
): Promise<{ sampleCount: number; batchFiles: string[] }> {
  const cards = JSON.parse(await readFile(join(runDir, 'cards.json'), 'utf8')) as {
    id: string
    role?: string
    lecture?: number
    slide?: number
    question: string
    answer: string
    extra?: string
    exam?: { papers: number; fromSlides: boolean }
  }[]
  const slideMap = parseSlidesTxt(await readFile(join(runDir, 'slides.txt'), 'utf8'))

  // Stratified deterministic sample: sort by lecture, then evenly space across entire deck
  const sorted = [...cards].sort((a, b) => a.id.localeCompare(b.id))
  const n = Math.min(sampleSize, sorted.length)
  const picked: typeof sorted = []
  for (let i = 0; i < n; i++) {
    picked.push(sorted[Math.floor((i * sorted.length) / n)]!)
  }

  const outDir = join(runDir, 'b4-precision')
  const batchesDir = join(outDir, 'batches')
  const verdictsDir = join(outDir, 'verdicts')
  await mkdir(batchesDir, { recursive: true })
  await mkdir(verdictsDir, { recursive: true })

  const batchFiles: string[] = []
  for (let start = 0; start < picked.length; start += batchSize) {
    const slice = picked.slice(start, start + batchSize).map((c) => {
      const lec = c.lecture ?? (Number(/^(\d+)-/.exec(c.id)?.[1]) || 1)
      const slide = c.slide ?? 1
      return {
        id: c.id,
        role: c.role ?? 'definition',
        lecture: lec,
        slide,
        exam: c.exam ?? null,
        question: c.question,
        answer: c.answer,
        extra: c.extra ?? '',
        slideText: slideMap.get(`${lec}.${slide}`) ?? '',
      }
    })
    const name = `${String(Math.floor(start / batchSize) + 1).padStart(2, '0')}.json`
    const fullPath = join(batchesDir, name)
    await writeFile(fullPath, `${JSON.stringify(slice, null, 1)}\n`)
    batchFiles.push(fullPath)
  }
  return { sampleCount: picked.length, batchFiles }
}

const PrecisionVerdictSchema = z.object({
  id: z.string(),
  clarity: z.enum(['clear', 'ambiguous', 'unclear', 'wrong']),
  defect: z.enum(['none', 'hallucination', 'admin', 'needs_exam_context', 'trivial']),
  note: z.string(),
})

export interface JudgePrecisionReport {
  sampled: number
  clearRate: number
  ambiguousRate: number
  unclearRate: number
  wrongRate: number
  defectFreeRate: number
  defects: Record<string, number>
  examples: z.infer<typeof PrecisionVerdictSchema>[]
}

export async function scorePrecisionRun(runDir: string): Promise<JudgePrecisionReport> {
  const outDir = join(runDir, 'b4-precision')
  const vDir = join(outDir, 'verdicts')
  const files = (await readdir(vDir)).filter((f) => f.endsWith('.json')).sort()
  const verdicts: z.infer<typeof PrecisionVerdictSchema>[] = []
  for (const name of files) {
    const arr = z
      .array(PrecisionVerdictSchema)
      .parse(JSON.parse(await readFile(join(vDir, name), 'utf8')))
    verdicts.push(...arr)
  }
  const n = verdicts.length || 1
  const countClarity = (c: string) => verdicts.filter((v) => v.clarity === c).length
  const defects: Record<string, number> = {
    none: 0,
    hallucination: 0,
    admin: 0,
    needs_exam_context: 0,
    trivial: 0,
  }
  for (const v of verdicts) defects[v.defect] = (defects[v.defect] ?? 0) + 1

  const report: JudgePrecisionReport = {
    sampled: verdicts.length,
    clearRate: countClarity('clear') / n,
    ambiguousRate: countClarity('ambiguous') / n,
    unclearRate: countClarity('unclear') / n,
    wrongRate: countClarity('wrong') / n,
    defectFreeRate: (defects.none ?? 0) / n,
    defects,
    examples: verdicts.filter((v) => v.clarity !== 'clear' || v.defect !== 'none').slice(0, 20),
  }
  await writeFile(join(outDir, 'judge-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  return report
}

export async function existsFile(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}
