import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const blind = join(import.meta.dirname, '../eval/blind.ts')
const run = async (...args: string[]) => {
  const res = await promisify(execFile)('node', [blind, ...args]).catch(
    (e: { code: number; stdout: string; stderr: string }) => e,
  )
  return { out: `${res.stdout}${res.stderr}`, code: 'code' in res ? res.code : 0 }
}
const write = (path: string, value: unknown) => writeFile(path, JSON.stringify(value))

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'blind-'))
  const folder = join(root, 'eval')
  await mkdir(join(folder, 'labels'), { recursive: true })
  const concepts = ['01-risk', '01-uncertainty', '01-insurance', '02-bird-in-hand', '03-loop']
  await write(
    join(folder, 'cards.json'),
    concepts.flatMap((c) => [
      { id: `${c}-definition-1`, question: `Lectern ${c}?`, answer: 'L answer' },
      { id: `${c}-cloze-list-1`, question: `Lectern ${c} [...]`, answer: 'L gap' },
    ]),
  )
  await write(
    join(folder, 'reference.json'),
    [...concepts, 'none'].map((c, i) => ({
      id: i + 1,
      deck: 'Deck',
      question: `Reference ${c}?`,
      answer: 'R answer',
      source: 'Lecture 1',
      asked: null,
    })),
  )
  await write(join(folder, 'labels/01.json'), [
    ...concepts.map((c, i) => ({
      id: i + 1,
      match: i % 2 ? 'partial' : 'same',
      card: `${c}-definition-1`,
      stated: null,
    })),
    { id: 6, match: 'none', card: null, stated: 'absent' },
  ])
  return { root, folder }
}

const keyOf = async (path: string) =>
  JSON.parse(await readFile(path, 'utf8')) as {
    seed: number
    pairs: { pair: number; concept: string; lectern: 'A' | 'B' }[]
  }

describe('the blind sample', () => {
  it('draws balanced blind pairs, repeats deterministically with a seed, and caps at available concepts', async () => {
    const { root, folder } = await setup()
    const [sample, key] = [join(root, 'sample.txt'), join(root, 'key.json')]
    expect((await run('draw', folder, sample, key, '--size', '3', '--seed', '7')).out).toContain(
      '3 pairs drawn from 5 concepts matched in both decks, seed 7',
    )
    const { pairs, seed } = await keyOf(key)
    expect(seed).toBe(7)
    expect(pairs.map((p) => p.concept.slice(0, 2)).sort()).toEqual(['01', '02', '03'])
    const text = await readFile(sample, 'utf8')
    expect(text).toContain('Pair 3')
    expect(text).toContain('Lectern is:')
    expect(text).not.toMatch(/Lecture 1|Deck|definition|cloze-list|none|\[\.\.\.\]/)
    const first = pairs[0]!
    const [a, b] = text.split(/^Pair 1$/m)[1]!.split(/^B$/m)
    expect(a).toContain(first.lectern === 'A' ? 'Lectern' : 'Reference')
    expect(b).toContain(first.lectern === 'A' ? 'Reference' : 'Lectern')
    for (const { pair, concept } of pairs) {
      const block = text.split(/^Pair /m)[pair]!
      expect(block.match(/Lectern \S+\?|Reference \S+\?/g)).toEqual(
        expect.arrayContaining([`Lectern ${concept}?`, `Reference ${concept}?`]),
      )
    }
    await run(
      'draw',
      folder,
      join(root, 'sample2.txt'),
      join(root, 'key2.json'),
      '--size',
      '3',
      '--seed',
      '7',
    )
    expect(await readFile(join(root, 'key2.json'), 'utf8')).toBe(await readFile(key, 'utf8'))
    expect((await run('draw', folder, join(root, 's.txt'), join(root, 'k.json'))).out).toContain(
      '5 pairs drawn from 5 concepts',
    )
  })

  it('scores answers against the key and rejects invalid inputs', async () => {
    const { root, folder } = await setup()
    const [sample, key] = [join(root, 'sample.txt'), join(root, 'key.json')]
    await run('draw', folder, sample, key, '--size', '4', '--seed', '1')
    const { pairs } = await keyOf(key)
    const other = (side: 'A' | 'B') => (side === 'A' ? 'B' : 'A')
    const answers = [
      [pairs[0]!.lectern, pairs[0]!.lectern],
      [other(pairs[1]!.lectern), other(pairs[1]!.lectern)],
      ['?', '='],
      ['', ''],
    ]
    const text = (await readFile(sample, 'utf8'))
      .split(/^(?=Pair \d+$)/m)
      .map((block, i) =>
        i === 0
          ? block
          : block
              .replace(/^Lectern is:.*$/m, `Lectern is: ${answers[i - 1]![0]}`)
              .replace(/^Prefer:.*$/m, `Prefer: ${answers[i - 1]![1]!.toLowerCase()}`),
      )
      .join('')
    await writeFile(sample, text)
    const scored = await run('score', sample, key)
    expect(scored.code).toBe(0)
    expect(scored.out).toContain('Pairs answered: 3 of 4')
    expect(scored.out).toContain('Told apart: 1 of 3 (33%)')
    expect(scored.out).toContain("Lectern's preferred: 1 of 3 (33%)")
    expect(scored.out).toContain('Reference preferred: 1 of 3 (33%)')
    expect(scored.out).toContain('No preference: 1 of 3 (33%)')

    await writeFile(sample, 'Pair 1\n\nLectern is: C\nPrefer: A\n')
    expect((await run('score', sample, key)).out).toContain('takes A, B or ?')
    await writeFile(sample, 'Pair 9\n\nLectern is: A\nPrefer: A\n')
    expect((await run('score', sample, key)).out).toContain('Pair 9 is not in the key')
    expect((await run('draw', folder, sample, key, '--size', '0')).out).toContain('--size')
  })
})
