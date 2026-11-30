import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const bench = join(import.meta.dirname, '../eval/bench.ts')
const run = async (...args: string[]) => {
  const res = await promisify(execFile)('node', [bench, ...args]).catch(
    (e: { code: number; stdout: string; stderr: string }) => e,
  )
  return { out: `${res.stdout}${res.stderr}`, code: 'code' in res ? res.code : 0 }
}
const write = (path: string, value: unknown) => writeFile(path, JSON.stringify(value))

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'bench-'))
  const [papers, deck] = [join(root, 'papers'), join(root, 'run')]
  await mkdir(papers)
  await mkdir(deck)
  const q = (number: string, knows: string) => ({
    number,
    asks: `Q${number}`,
    marks: 2,
    points: [{ knows, marks: 2, kind: 'recall', basis: 'slides' }],
  })
  await write(join(papers, 'Summer 26.json'), {
    paper: 'Summer 26',
    total: 4,
    choices: [],
    questions: [
      q('1', 'The value proposition is the unique offering a firm promises.'),
      q('2', 'Effectuation starts from the available means.'),
    ],
  })
  await write(join(deck, 'cards.json'), [
    { id: 'vp', question: 'What is a value proposition?', answer: 'The unique offering.' },
    { id: 'means', question: 'What does effectuation start from?', answer: 'Available means.' },
  ])
  const rubric = join(root, 'rubric.json')
  expect((await run('rubric', 'Course', papers, rubric)).out).toContain('2 points for 4 marks')
  return { root, deck, rubric }
}

describe('the exam eval CLI', () => {
  it('goes from rubric over batches and verdicts to report and compare', async () => {
    const { root, deck, rubric } = await setup()
    expect((await run('report', rubric, deck)).out).toContain('undecided pairs')
    expect((await run('batches', rubric, deck)).out).toContain('open pairs on 2 of 2 points')
    const batch = JSON.parse(await readFile(join(deck, 'pairs/01.json'), 'utf8')) as {
      point: string
      cards: { id: string }[]
    }[]
    const verdicts = batch.flatMap(({ point, cards }) =>
      cards.map((c) => ({
        point,
        card: c.id,
        verdict: point.endsWith('/1/1') && c.id === 'vp' ? 'same' : 'no',
      })),
    )
    await write(join(deck, 'verdicts/01.json'), verdicts)
    const report = await run('report', rubric, deck)
    expect(report.code).toBe(0)
    expect(report.out).toContain('Held: 50.0% of the marks, 1 of 2 points')
    expect((await run('batches', rubric, deck)).out).toContain('0 open pairs')
    expect(
      Object.keys(JSON.parse(await readFile(join(root, 'verdicts.json'), 'utf8')) as object),
    ).toHaveLength(verdicts.length)
    const compared = await run('compare', rubric, deck, deck)
    expect(compared.out).toContain('Difference: +0.0 points of coverage')
    expect(compared.out).toContain('Too few questions for an interval')
  })

  it('rejects unknown cards, broken verdicts.json, and invalid batch sizes', async () => {
    const { root, deck, rubric } = await setup()
    await mkdir(join(deck, 'verdicts'))
    await write(join(deck, 'verdicts/01.json'), [
      { point: 'Summer 26/1/1', card: 'vq', verdict: 'same' },
    ])
    expect((await run('report', rubric, deck)).out).toContain('the card vq, which the run lacks')
    await writeFile(join(root, 'verdicts.json'), '{"abc": "sa')
    expect((await run('batches', rubric, deck)).out).toContain('verdicts.json cannot be read')
    expect(await readFile(join(root, 'verdicts.json'), 'utf8')).toBe('{"abc": "sa')
    for (const size of ['0', '2.5', 'abc']) {
      expect((await run('batches', rubric, deck, '--size', size)).out).toContain(
        '--size is a whole number above zero',
      )
    }
  })

  it('gives one gate verdict: better, or stopped by a guard', async () => {
    const { root, rubric } = await setup()
    async function judgedRun(name: string, held: string[], calls: number) {
      const deck = join(root, name)
      await mkdir(deck)
      await write(join(deck, 'cards.json'), [
        {
          id: `${name}-vp`,
          question: 'What is a value proposition?',
          answer: `The unique offering (${name}).`,
        },
        {
          id: `${name}-means`,
          question: 'What does effectuation start from?',
          answer: `Available means (${name}).`,
        },
      ])
      await write(join(deck, 'meta.json'), { effort: { calls, outputTokens: 1000 } })
      await run('batches', rubric, deck)
      const batch = JSON.parse(await readFile(join(deck, 'pairs/01.json'), 'utf8')) as {
        point: string
        cards: { id: string }[]
      }[]
      await write(
        join(deck, 'verdicts/01.json'),
        batch.flatMap(({ point, cards }) =>
          cards.map((c) => ({
            point,
            card: c.id,
            verdict:
              ((point.endsWith('/1/1') && c.id.endsWith('-vp')) ||
                (point.endsWith('/2/1') && c.id.endsWith('-means'))) &&
              held.some((h) => c.id.endsWith(h))
                ? 'same'
                : 'no',
          })),
        ),
      )
      return deck
    }
    const old = [await judgedRun('old1', ['-vp'], 100), await judgedRun('old2', ['-vp'], 100)]
    const passed = await run(
      'gate',
      rubric,
      '--old',
      old[0]!,
      '--old',
      old[1]!,
      '--new',
      await judgedRun('new1', ['-vp', '-means'], 105),
    )
    expect(passed.out).toContain('Old: 50.0% of the marks over 2 builds (50.0%, 50.0%)')
    expect(passed.out).toContain('holds  calls: 100 to 105, at most 110')
    expect(passed.out.trim().endsWith('Verdict: better')).toBe(true)
    const stopped = await run(
      'gate',
      rubric,
      '--old',
      old[0]!,
      '--old',
      old[1]!,
      '--new',
      await judgedRun('new2', ['-vp', '-means'], 130),
    )
    expect(stopped.out).toContain('FAILS  calls: 100 to 130, at most 110')
    expect(stopped.out.trim().endsWith('Verdict: guard')).toBe(true)
  })
})
