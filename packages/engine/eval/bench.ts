#!/usr/bin/env node
/** Held-out exam benchmark CLI: rubric, batches, report, compare, and gate. */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { answerLengths, gate, type Build } from './bench/gate.ts'
import { assemble, PaperSchema } from './bench/rubric.ts'
import {
  compare,
  considered,
  coverage,
  ingest,
  LabelSchema,
  open,
  RubricSchema,
  score,
  shortlist,
  standings,
  type Card,
  type Label,
  type Rubric,
  type Standing,
  VERDICTS,
  type Verdicts,
} from './bench/score.ts'

const SHORTLIST = 8
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    size: { type: 'string' },
    old: { type: 'string', multiple: true },
    new: { type: 'string', multiple: true },
  },
})
const [step, rubricPath, ...runs] = positionals

const json = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as unknown
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const percent = (share: number) => `${(100 * share).toFixed(1)}%`

async function files(folder: string): Promise<string[]> {
  const names = await readdir(folder).catch((error: unknown) => {
    if (missing(error)) return [] as string[]
    throw error
  })
  return names.filter((n) => n.endsWith('.json')).sort()
}

async function rubric(course: string, folder: string, out: string): Promise<void> {
  const papers = []
  for (const name of await files(folder))
    papers.push(PaperSchema.parse(await json(join(folder, name))))
  const made = assemble(course, papers)
  await writeFile(out, `${JSON.stringify(made, null, 1)}\n`)
  console.log(
    `${made.points.length} points for ${papers.reduce((s, p) => s + p.total, 0)} marks in ${papers.length} papers`,
  )
}

async function load(
  run: string,
): Promise<{ rubric: Rubric; cards: Card[]; labels: Label[]; verdicts: Verdicts }> {
  const r = RubricSchema.parse(await json(rubricPath!))
  const cards = z
    .array(z.object({ id: z.string(), question: z.string(), answer: z.string() }))
    .parse(await json(join(run, 'cards.json')))
  if (new Set(cards.map((c) => c.id)).size !== cards.length)
    throw new Error(`${run}: two cards of cards.json carry the same id.`)
  const kept = join(dirname(resolve(rubricPath!)), 'verdicts.json')
  const verdicts: Verdicts = z.record(z.string(), z.enum(VERDICTS)).parse(
    await json(kept).catch((error: unknown) => {
      if (missing(error)) return {}
      throw new Error(`${kept} cannot be read: ${(error as Error).message}`)
    }),
  )
  const labels: Label[] = []
  for (const name of await files(join(run, 'verdicts')))
    labels.push(...z.array(LabelSchema).parse(await json(join(run, 'verdicts', name))))
  const { added, differing } = ingest(labels, r.points, cards, verdicts)
  if (added > 0) {
    await writeFile(kept, `${JSON.stringify(verdicts, null, 1)}\n`)
    console.log(`${added} new verdicts kept in ${kept}`)
  }
  if (differing > 0)
    console.log(`${differing} verdicts differ from ones kept earlier, which stand.`)
  return { rubric: r, cards, labels, verdicts }
}

async function batches(run: string, size: number): Promise<void> {
  if (!Number.isInteger(size) || size < 1) throw new Error('--size is a whole number above zero.')
  const { rubric: r, cards, verdicts } = await load(run)
  const short = shortlist(r.points, cards, SHORTLIST)
  const pairs = open(r.points, short, verdicts)
  await rm(join(run, 'pairs'), { recursive: true, force: true })
  await mkdir(join(run, 'pairs'), { recursive: true })
  await mkdir(join(run, 'verdicts'), { recursive: true })
  for (let start = 0; start < pairs.length; start += size) {
    const name = `${String(start / size + 1).padStart(2, '0')}.json`
    const lines = pairs
      .slice(start, start + size)
      .map(({ point, cards: cs }) =>
        JSON.stringify({ point: point.id, asks: point.asks, knows: point.knows, cards: cs }),
      )
      .join(',\n')
    await writeFile(join(run, 'pairs', name), `[\n${lines}\n]\n`)
  }
  const count = pairs.reduce((sum, e) => sum + e.cards.length, 0)
  console.log(
    `${count} open pairs on ${pairs.length} of ${r.points.length} points, in ${Math.ceil(pairs.length / size)} batches`,
  )
  const alone = r.points.filter((p) => short.get(p.id)!.length === 0)
  if (alone.length > 0)
    console.log(`${alone.length} points share no word with any card and go unjudged as not held.`)
}

async function judged(run: string): Promise<Standing[]> {
  const { rubric: r, cards, labels, verdicts } = await load(run)
  const short = shortlist(r.points, cards, SHORTLIST)
  const pairs = open(r.points, short, verdicts)
  if (pairs.length > 0)
    throw new Error(`${run}: ${pairs.length} points have undecided pairs. Run batches and judge.`)
  return standings(r.points, considered(r.points, cards, short, labels), verdicts)
}

function line(name: string, list: Standing[]): string {
  const { coverage: cov, interval } = score(list)
  const held = list.filter((s) => s.verdict === 'same').length
  const range = interval ? ` (${percent(interval[0])} to ${percent(interval[1])})` : ''
  return `${name}: ${percent(cov)} of the marks${range}, ${held} of ${list.length} points`
}

async function report(run: string): Promise<void> {
  const list = await judged(run)
  console.log(line('Held', list))
  console.log(
    `  concept on a card, point missing: ${list.filter((s) => s.verdict === 'partial').length} points`,
  )
  console.log(`  nothing: ${list.filter((s) => s.verdict === 'no').length} points`)
  for (const kind of ['recall', 'apply'] as const) {
    const own = list.filter((s) => s.point.kind === kind)
    if (own.length > 0) console.log(line(`  ${kind}`, own))
  }
  for (const paper of new Set(list.map((s) => s.point.paper))) {
    console.log(
      line(
        `  ${paper}`,
        list.filter((s) => s.point.paper === paper),
      ),
    )
  }
  await writeFile(
    join(run, 'standings.json'),
    `${JSON.stringify(
      list.map((s) => ({ point: s.point.id, verdict: s.verdict, card: s.card })),
      null,
      1,
    )}\n`,
  )
}

async function compareRuns(first: string, second: string): Promise<void> {
  const a = await judged(first)
  const b = await judged(second)
  console.log(line(first, a))
  console.log(line(second, b))
  const { difference, interval, gained, lost } = compare(a, b)
  const sign = (share: number) => `${share >= 0 ? '+' : ''}${(100 * share).toFixed(1)}`
  if (interval) {
    const [low, high] = interval
    console.log(
      `Difference: ${sign(difference)} points of coverage (${sign(low)} to ${sign(high)})`,
    )
    console.log(
      low > 0 || high < 0
        ? 'The interval excludes zero: these two decks differ on this exam. Builds of the same code differ too, so a change of code needs the bar of RFD 14.'
        : 'The interval holds zero: no difference shown.',
    )
  } else {
    console.log(`Difference: ${sign(difference)} points of coverage`)
    console.log('Too few questions for an interval: no difference shown.')
  }
  for (const point of gained) console.log(`  gained ${point.id}: ${point.knows}`)
  for (const point of lost) console.log(`  lost   ${point.id}: ${point.knows}`)
}

async function build(run: string): Promise<Build> {
  const list = await judged(run)
  const cards = z.array(z.object({ answer: z.string() })).parse(await json(join(run, 'cards.json')))
  const { effort } = z
    .object({ effort: z.object({ calls: z.number(), outputTokens: z.number() }) })
    .parse(await json(join(run, 'meta.json')))
  const { mean, p90 } = answerLengths(cards.map((c) => c.answer))
  return {
    coverage: coverage(list),
    cards: cards.length,
    answerWords: mean,
    answerWordsP90: p90,
    calls: effort.calls,
    outputTokens: effort.outputTokens,
  }
}

const GUARD_NAMES = {
  cards: 'cards',
  answerWords: 'words an answer',
  answerWordsP90: 'words, nine answers in ten',
  calls: 'calls',
  outputTokens: 'tokens written',
} as const

async function gateRuns(oldRuns: string[], newRuns: string[]): Promise<void> {
  const old: Build[] = []
  for (const run of oldRuns) old.push(await build(run))
  const next: Build[] = []
  for (const run of newRuns) next.push(await build(run))
  const result = gate(old, next)
  const side = (name: string, builds: Build[], s: number) =>
    `${name}: ${percent(s)} of the marks over ${builds.length} builds (${builds.map((b) => percent(b.coverage)).join(', ')})`
  console.log(side('Old', old, result.old))
  console.log(side('New', next, result.new))
  const points = (share: number) => `${share >= 0 ? '+' : ''}${(100 * share).toFixed(1)}`
  console.log(
    `Difference: ${points(result.difference)} points, where builds of the same code make ${(100 * result.bar).toFixed(1)} believable`,
  )
  for (const g of result.guards) {
    const figure = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1))
    console.log(
      `  ${g.holds ? 'holds' : 'FAILS'}  ${GUARD_NAMES[g.guard]}: ${figure(g.old)} to ${figure(g.new)}, at most ${figure(g.limit)}`,
    )
  }
  console.log(`Verdict: ${result.verdict}`)
}

const folders = runs.map((r) => resolve(r))
if (step === 'rubric' && positionals.length === 4)
  await rubric(positionals[1]!, resolve(positionals[2]!), resolve(positionals[3]!))
else if (step === 'batches' && folders.length === 1)
  await batches(folders[0]!, Number(values.size ?? 27))
else if (step === 'report' && folders.length === 1) await report(folders[0]!)
else if (step === 'compare' && folders.length === 2) await compareRuns(folders[0]!, folders[1]!)
else if (step === 'gate' && folders.length === 0 && values.old && values.new)
  await gateRuns(
    values.old.map((r) => resolve(r)),
    values.new.map((r) => resolve(r)),
  )
else {
  console.error(
    'Usage: bench rubric <course> <papers folder> <rubric.json> | batches <rubric.json> <run> [--size 27] | report <rubric.json> <run> | compare <rubric.json> <run> <run> | gate <rubric.json> --old <run>... --new <run>...',
  )
  process.exit(2)
}
