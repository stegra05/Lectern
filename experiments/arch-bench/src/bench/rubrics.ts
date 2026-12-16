/**
 * B1 (Ent unseen exam), B2 (GDB held-out German exam), and B3 (Figure-only visual recall)
 * rubric builders and shared bench.ts wrapper utilities.
 */

import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { pdfjsReader } from '../../../../packages/engine/src/adapters/pdfjs.ts'
import { answerLengths, gate, type Build } from '../../../../packages/engine/eval/bench/gate.ts'
import { assemble, PaperSchema } from '../../../../packages/engine/eval/bench/rubric.ts'
import {
  considered,
  coverage,
  ingest,
  open,
  RubricSchema,
  score,
  shortlist,
  standings,
  VERDICTS,
  type Card,
  type Label,
  type Rubric,
  type Verdicts,
} from '../../../../packages/engine/eval/bench/score.ts'
import { GDB_HELD_OUT_EXAMS } from '../datasets.ts'
import { MAIN_EVAL_ROOT, MeteredLLM, type ImageInput } from '../llm.ts'

const REPO_EVAL = '/Users/stef/Projects/study-tools/lectern/eval-results'

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** B1: Ensure isolated flash-judged Entrepreneurship rubric & verdict cache (copied from existing flash baseline). */
export async function ensureEntBenchDir(split: 'dev' | 'test' = 'dev'): Promise<{
  dir: string
  rubricPath: string
}> {
  const dir = join(MAIN_EVAL_ROOT, split === 'dev' ? 'rubric-ent-dev' : 'rubric-ent-test')
  await mkdir(dir, { recursive: true })
  const rubricPath = join(dir, `rubric-${split}.json`)
  const verdictsPath = join(dir, 'verdicts.json')
  if (!(await exists(rubricPath))) {
    const src =
      split === 'dev'
        ? join(REPO_EVAL, 'bench/entrepreneurship-flash/rubric-dev.json')
        : join(REPO_EVAL, 'bench/entrepreneurship/rubric-test.json')
    await copyFile(src, rubricPath)
  }
  if (!(await exists(verdictsPath))) {
    if (split === 'dev' && (await exists(join(REPO_EVAL, 'bench/entrepreneurship-flash/verdicts.json')))) {
      await copyFile(join(REPO_EVAL, 'bench/entrepreneurship-flash/verdicts.json'), verdictsPath)
    } else {
      await writeFile(verdictsPath, '{}\n')
    }
  }
  return { dir, rubricPath }
}

/** B3: Build figure-only visual recall rubric from Steffen's vetted reference deck (stated === 'picture'). */
export async function ensureFigureRubric(): Promise<{ dir: string; rubricPath: string; count: number }> {
  const dir = join(MAIN_EVAL_ROOT, 'rubric-figures')
  await mkdir(dir, { recursive: true })
  const rubricPath = join(dir, 'rubric-figures.json')
  const verdictsPath = join(dir, 'verdicts.json')
  if (await exists(rubricPath)) {
    const existing = RubricSchema.parse(JSON.parse(await readFile(rubricPath, 'utf8')))
    return { dir, rubricPath, count: existing.points.length }
  }

  const refNotes = JSON.parse(
    await readFile(join(REPO_EVAL, 'v3-eval/spread-1/reference.json'), 'utf8'),
  ) as { id: number; deck: string; question: string; answer: string; source: string }[]
  const byId = new Map(refNotes.map((n) => [n.id, n]))

  const picIds = new Set<number>()
  for (const labelDir of [
    join(REPO_EVAL, 'v3-eval/slides-run/labels'),
    join(REPO_EVAL, 'v3-eval/spread-1/labels'),
  ]) {
    const names = (await readdir(labelDir)).filter((n) => n.endsWith('.json')).sort()
    for (const name of names) {
      const rows = JSON.parse(await readFile(join(labelDir, name), 'utf8')) as {
        id: number
        stated: string | null
      }[]
      for (const r of rows) {
        if (r.stated === 'picture') picIds.add(r.id)
      }
    }
  }

  const byDeck = new Map<string, typeof refNotes>()
  for (const id of [...picIds].sort((a, b) => a - b)) {
    const note = byId.get(id)
    if (!note) continue
    const list = byDeck.get(note.deck) ?? []
    list.push(note)
    byDeck.set(note.deck, list)
  }

  const papers = [...byDeck.entries()].map(([deck, notes]) => ({
    paper: deck.replace(/^Entrepreneurship::/, ''),
    total: notes.length,
    choices: [],
    questions: notes.map((note, idx) => ({
      number: String(idx + 1),
      marks: 1,
      asks: note.question,
      points: [{ marks: 1, knows: note.answer, kind: 'recall' as const, basis: 'notes' as const }],
    })),
  }))

  const rubric = assemble('Entrepreneurship-Figures', papers)
  await writeFile(rubricPath, `${JSON.stringify(rubric, null, 1)}\n`)
  if (!(await exists(verdictsPath))) await writeFile(verdictsPath, '{}\n')
  return { dir, rubricPath, count: rubric.points.length }
}

const GdbPaperExtractSchema = z.object({
  questions: z.array(
    z.object({
      number: z.string(),
      marks: z.number(),
      kind: z.enum(['recall', 'apply']),
      chapter_topic: z.string(),
      in_gdb_core: z.boolean(),
      asks: z.string(),
      points: z.array(
        z.object({
          marks: z.number(),
          knows: z.string(),
        }),
      ),
    }),
  ),
})

/**
 * B2: Build clean atomic held-out rubric for `gdb-core` from WS21:22 Retake & WS22:23 Endterm
 * using `gpt-6.3-astra` once (strictly filtered to chapters 2, 3, 4, 6, 9, 10, 11).
 */
export async function ensureGdbRubric(llm: MeteredLLM): Promise<{
  dir: string
  rubricPath: string
  count: number
}> {
  const dir = join(MAIN_EVAL_ROOT, 'rubric-gdb-core')
  await mkdir(dir, { recursive: true })
  const rubricPath = join(dir, 'rubric-gdb-core.json')
  const verdictsPath = join(dir, 'verdicts.json')
  if (await exists(rubricPath)) {
    const existing = RubricSchema.parse(JSON.parse(await readFile(rubricPath, 'utf8')))
    return { dir, rubricPath, count: existing.points.length }
  }

  const papers: z.infer<typeof PaperSchema>[] = []
  for (const pdfPath of GDB_HELD_OUT_EXAMS) {
    const paperName = pdfPath.split('/').at(-1)!.replace(/\.pdf$/i, '')
    const bytes = new Uint8Array(await readFile(pdfPath))
    const rawPages = await pdfjsReader.readSlides(bytes)
    // Render content pages (skip cover p1 and empty last pages)
    const contentPages = rawPages
      .map((lines, i) => ({ page: i + 1, text: lines.join(' ') }))
      .filter((p) => p.page >= 2 && p.text.length > 200 && !/seite leer/i.test(p.text))
    const rendered = await pdfjsReader.renderSlides(
      bytes,
      contentPages.slice(0, 10).map((p) => p.page),
    )
    const images: ImageInput[] = rendered.map((r) => ({
      label: `Exam page ${r.slide}:`,
      pngBase64: r.png,
      detail: 'low',
    }))
    const fullText = rawPages.map((lines, i) => `[Page ${i + 1}] ${lines.join(' / ')}`).join('\n')

    const res = await llm.completeJson(
      {
        model: 'gpt-6.3-astra',
        tag: `b2-rubric:${paperName}`,
        effort: 'medium',
        system: [
          'You create an atomic, self-contained exam grading rubric in German for TUM Grundlagen Datenbanken (IN0008).',
          'Each knowledge point MUST test exactly ONE atomic concept, rule, definition, SQL pattern, normalization rule, or concurrency/recovery fact that a flashcard could hold.',
          'ONLY include questions/subparts belonging to these 7 core chapters (set in_gdb_core=true ONLY for these):',
          '- Kap 2: Datenbankmodellierung (E/R-Modell, Kardinalitäten, Min-Max, Weak Entities, ISA, Umsetzung in Relationen)',
          '- Kap 3: Relationales Modell, Relationale Algebra, Tupelkalkül, Domänenkalkül, Division',
          '- Kap 4: SQL (DDL, DML, Joins, Aggregation, GROUP BY/HAVING, Subqueries, Rekursive CTEs, Views, NULL/3-wertige Logik)',
          '- Kap 6: Relationale Entwurfstheorie (Funktionale Abhängigkeiten, Armstrong-Axiome, Attributhülle, Kanonische Überdeckung, Schlüssel, 1NF/2NF/3NF/BCNF, Verlustlosigkeit, Abhängigkeitserhaltung)',
          '- Kap 9: Transaktionsverwaltung (ACID, Anomalien: Lost Update, Dirty Read, Non-Repeatable Read, Phantom)',
          '- Kap 10: Fehlerbehandlung & Recovery (WAL, Force/Steal, Checkpoints, Redo/Undo, ARIES)',
          '- Kap 11: Mehrbenutzersynchronisation (Konfliktserialisierbarkeit, Serialisierbarkeitsgraph, 2PL, Striktes 2PL, RC/ACA/ST, Zeitstempel, MVCC, Deadlocks)',
          'EXCLUDE questions about B-Bäume / Speicherhierarchie / Physische Organisation (Kap 7), Anfrageoptimierung / Join-Algorithmen (Kap 8), Sicherheit / SQL-Injection / RBAC (Kap 12), XML/BigData/NoSQL.',
          'For pure calculation/coding tasks on an unseen table/query, extract the underlying REUSABLE knowledge point (e.g. how 3NF/BCNF is defined, how ACA histories are defined, how recursive CTE UNION ALL works, how relational division works) as kind="recall", OR mark case-specific trace calculations as kind="apply".',
        ].join('\n'),
        images,
        prompt: [
          `Held-out GDB exam paper: ${paperName}`,
          fullText,
          '',
          'Extract every atomic rubric question + points for the 7 core chapters above.',
          'Ensure every `asks` and `knows` is crisp, self-contained German (1-2 sentences, 1 atomic fact per point).',
        ].join('\n'),
      },
      GdbPaperExtractSchema,
    )

    const seenNumbers = new Set<string>()
    const coreQs = res.questions
      .filter((q) => q.in_gdb_core && q.points.length > 0)
      .map((q, idx) => {
        const baseNum = q.number.trim() || String(idx + 1)
        let num = baseNum
        let suffix = 2
        while (seenNumbers.has(num)) {
          num = `${baseNum}.${suffix++}`
        }
        seenNumbers.add(num)
        const pts = q.points
          .filter((p) => p.knows.trim().length > 5)
          .map((p) => ({
            marks: Math.max(0.5, Math.round(p.marks * 2) / 2),
            knows: p.knows.trim(),
            kind: q.kind,
            basis: 'solution' as const,
          }))
        const ptSum = pts.reduce((s, p) => s + p.marks, 0)
        return {
          number: num,
          marks: Math.max(0.5, ptSum),
          asks: q.asks.trim(),
          points: pts,
        }
      })
      .filter((q) => q.points.length > 0)

    const total = coreQs.reduce((s, q) => s + q.marks, 0)
    papers.push(PaperSchema.parse({ paper: paperName, total, choices: [], questions: coreQs }))
  }

  const rubric = assemble('GDB-Core', papers)
  await writeFile(rubricPath, `${JSON.stringify(rubric, null, 1)}\n`)
  if (!(await exists(verdictsPath))) await writeFile(verdictsPath, '{}\n')
  return { dir, rubricPath, count: rubric.points.length }
}

const SHORTLIST = 8

const LocalLabelSchema = z.object({
  point: z.string(),
  card: z.string(),
  verdict: z.enum(VERDICTS),
})

/** Prepare unjudged pair batches for a run against a rubric (identical semantics to bench.ts). */
export async function prepareRubricBatches(params: {
  rubricPath: string
  runDir: string
  subDirName: string
  batchSize?: number
}): Promise<{
  totalPoints: number
  openPoints: number
  openPairs: number
  batchFiles: string[]
}> {
  const { rubricPath, runDir, subDirName, batchSize = 35 } = params
  const rubric: Rubric = RubricSchema.parse(JSON.parse(await readFile(rubricPath, 'utf8')))
  const cards: Card[] = z
    .array(z.object({ id: z.string(), question: z.string(), answer: z.string() }))
    .parse(JSON.parse(await readFile(join(runDir, 'cards.json'), 'utf8')))
  const verdictsPath = join(dirname(rubricPath), 'verdicts.json')
  const verdicts: Verdicts = (await exists(verdictsPath))
    ? z.record(z.string(), z.enum(VERDICTS)).parse(JSON.parse(await readFile(verdictsPath, 'utf8')))
    : {}

  const evalDir = join(runDir, subDirName)
  const pairsDir = join(evalDir, 'pairs')
  const vDir = join(evalDir, 'verdicts')

  // Ingest any existing verdicts in vDir first
  const existingVerdictFiles = (await exists(vDir))
    ? (await readdir(vDir)).filter((f) => f.endsWith('.json')).sort()
    : []
  const labels: Label[] = []
  for (const name of existingVerdictFiles) {
    labels.push(...z.array(LocalLabelSchema).parse(JSON.parse(await readFile(join(vDir, name), 'utf8'))))
  }
  if (labels.length > 0) {
    const { added } = ingest(labels, rubric.points, cards, verdicts)
    if (added > 0) await writeFile(verdictsPath, `${JSON.stringify(verdicts, null, 1)}\n`)
  }

  const short = shortlist(rubric.points, cards, SHORTLIST)
  const pairs = open(rubric.points, short, verdicts)

  await rm(pairsDir, { recursive: true, force: true })
  await mkdir(pairsDir, { recursive: true })
  await mkdir(vDir, { recursive: true })

  const batchFiles: string[] = []
  for (let start = 0; start < pairs.length; start += batchSize) {
    const name = `${String(Math.floor(start / batchSize) + 1).padStart(2, '0')}.json`
    const lines = pairs
      .slice(start, start + batchSize)
      .map(({ point, cards: cs }) =>
        JSON.stringify({ point: point.id, asks: point.asks, knows: point.knows, cards: cs }),
      )
      .join(',\n')
    const fullPath = join(pairsDir, name)
    await writeFile(fullPath, `[\n${lines}\n]\n`)
    batchFiles.push(fullPath)
  }

  const openPairs = pairs.reduce((s, e) => s + e.cards.length, 0)
  return { totalPoints: rubric.points.length, openPoints: pairs.length, openPairs, batchFiles }
}

export interface RubricReport {
  coverage: number
  interval: [number, number] | null
  heldPoints: number
  partialPoints: number
  noPoints: number
  totalPoints: number
  recallCoverage: number
  applyCoverage: number
  cards: number
  answerWordsMean: number
  answerWordsP90: number
}

/** Ingest judged verdicts from `<runDir>/<subDirName>/verdicts/` and compute exact RFD 14 score. */
export async function scoreRubricRun(params: {
  rubricPath: string
  runDir: string
  subDirName: string
}): Promise<RubricReport> {
  const { rubricPath, runDir, subDirName } = params
  const rubric: Rubric = RubricSchema.parse(JSON.parse(await readFile(rubricPath, 'utf8')))
  const cards: Card[] = z
    .array(z.object({ id: z.string(), question: z.string(), answer: z.string() }))
    .parse(JSON.parse(await readFile(join(runDir, 'cards.json'), 'utf8')))
  const verdictsPath = join(dirname(rubricPath), 'verdicts.json')
  const verdicts: Verdicts = (await exists(verdictsPath))
    ? z.record(z.string(), z.enum(VERDICTS)).parse(JSON.parse(await readFile(verdictsPath, 'utf8')))
    : {}

  const evalDir = join(runDir, subDirName)
  const vDir = join(evalDir, 'verdicts')
  const labels: Label[] = []
  if (await exists(vDir)) {
    for (const name of (await readdir(vDir)).filter((f) => f.endsWith('.json')).sort()) {
      labels.push(...z.array(LocalLabelSchema).parse(JSON.parse(await readFile(join(vDir, name), 'utf8'))))
    }
  }
  const { added } = ingest(labels, rubric.points, cards, verdicts)
  if (added > 0) await writeFile(verdictsPath, `${JSON.stringify(verdicts, null, 1)}\n`)

  const short = shortlist(rubric.points, cards, SHORTLIST)
  const missing = open(rubric.points, short, verdicts)
  if (missing.length > 0) {
    throw new Error(`${runDir} (${subDirName}): ${missing.length} points still have undecided pairs.`)
  }

  const list = standings(rubric.points, considered(rubric.points, cards, short, labels), verdicts)
  const res = score(list)
  const recallList = list.filter((s) => s.point.kind === 'recall')
  const applyList = list.filter((s) => s.point.kind === 'apply')
  const lens = answerLengths(cards.map((c) => c.answer))

  const report: RubricReport = {
    coverage: res.coverage,
    interval: res.interval ?? null,
    heldPoints: list.filter((s) => s.verdict === 'same').length,
    partialPoints: list.filter((s) => s.verdict === 'partial').length,
    noPoints: list.filter((s) => s.verdict === 'no').length,
    totalPoints: list.length,
    recallCoverage: recallList.length ? coverage(recallList) : 0,
    applyCoverage: applyList.length ? coverage(applyList) : 0,
    cards: cards.length,
    answerWordsMean: lens.mean,
    answerWordsP90: lens.p90,
  }
  await writeFile(join(evalDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await writeFile(
    join(evalDir, 'standings.json'),
    `${JSON.stringify(list.map((s) => ({ point: s.point.id, verdict: s.verdict, card: s.card, asks: s.point.asks, knows: s.point.knows })), null, 1)}\n`,
  )
  return report
}

export { gate, type Build }
