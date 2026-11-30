import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Decision, Event, Lecture } from '../src/api.ts'
import type { ModelRequest } from '../src/ports.ts'
import { EXAM, script, SLIDES } from './fixtures.ts'
import { onlyLecture2Costs, pipeline } from './harness.ts'
import { addSlides, makePdf } from './helpers.ts'

const h = pipeline()
const { courseOf, run, json, cards, calls } = h

describe('past exams', () => {
  beforeAll(async () => {
    await courseOf('01 Risk.pdf')
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'), await makePdf([EXAM]))
    await run({ type: 'build', course: 'course', goal: 'pass' })
  })

  it('stores questions once, prioritizes exam cards, and explains fallback answers', async () => {
    expect(await json('exams.json')).toEqual({
      papers: [
        {
          file: 'Winter 2025-26.pdf',
          questions: [
            {
              paper: 'Winter 2025-26',
              number: '1',
              text: 'What is risk according to Knight (1921)?',
            },
            {
              paper: 'Winter 2025-26',
              number: '2',
              text: 'When does Kickstarter release the money?',
            },
          ],
        },
      ],
    })
    const all = await cards('01')
    const exam = all.filter((c) => c.fields.Asked === '1x')
    expect(exam.map((c) => [c.fields.Front, c.fields.Source])).toEqual([
      ['Knight (1921): how is risk defined?', 'Lecture 1, slide 2; past exams'],
      [
        'Kickstarter: when does a project get its money?',
        'Past exams; the answer is not on the slides',
      ],
    ])
    expect(exam[1]!.fields.Slide).toBe('')
    expect(exam.map((c) => [c.exam, c.excerpt === ''])).toEqual([
      [{ papers: 1, fromSlides: true }, false],
      [{ papers: 1, fromSlides: false }, true],
    ])
    expect(all).toHaveLength(3)
    expect(
      calls('fill').some((r) =>
        r.prompt.includes('Past exams asked: When does Kickstarter release the money?'),
      ),
    ).toBe(true)

    const kickstarter = (await json<Lecture>('lectures/01/lecture.json')).topics
      .flatMap((t) => t.concepts)
      .find((c) => c.name === 'Kickstarter')!
    expect(kickstarter.facts[0]!.exam).toEqual({
      question: 'When does Kickstarter release the money?',
      papers: 1,
      fromSlides: false,
    })
    expect(await json<Decision[]>('decisions.json')).toContainEqual({
      lecture: null,
      kind: 'exams',
      text: '2 questions from 1 past papers came down to 2 questions that get a card first. The slides answer 1 of them; 1 the model answered from what it knows, and those cards say so.',
    })
  })
})

describe('incremental past paper build', () => {
  const QUESTION = 'How does the lean startup lower risk?'
  const ANSWER = 'Testing early lowers the risk of a venture.'
  const withSecondPaper = (request: ModelRequest): unknown => {
    if (request.context.startsWith('Exam paper: Summer 2026'))
      return { questions: [{ number: '1', text: QUESTION }] }
    if (request.prompt.includes('Sort the questions into families')) {
      return {
        families: [
          { question: QUESTION, members: ['Q1'], lecture: 3, concept: 'entrepreneurial risk' },
        ],
      }
    }
    if (request.prompt.startsWith('A question past exams'))
      return { answer: ANSWER, items: 0, slide: 2, fromSlides: true }
    if (request.task === 'fill' && request.prompt.includes(`Fact to test: ${ANSWER}`)) {
      return {
        cards: request.prompt
          .split(/^Fact to test: /m)
          .slice(1)
          .map((block, i) =>
            block.startsWith(ANSWER)
              ? {
                  card: String(i + 1),
                  cardType: /^Card type: ([^.]+)\./m.exec(block)![1],
                  question: 'Lean startup: why test early?',
                  answer: 'It ==lowers risk== before money is spent.',
                  extra: '',
                }
              : {
                  ...(
                    script({ ...request, prompt: `Fact to test: ${block}` }) as { cards: object[] }
                  ).cards[0],
                  card: String(i + 1),
                },
          ),
      }
    }
    return script(request)
  }

  it('estimates and reads only the new paper and appends to exams.json', async () => {
    await courseOf('01 Risk.pdf')
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'), await makePdf([EXAM]))
    await run({ type: 'build', course: 'course', goal: 'pass' })

    const price = { input: 1, cachedInput: 0.1, output: 4, fast: 2 }
    const estimateOf = async () =>
      (await run({ type: 'estimate', course: 'course' }, { price }))[0]!
    await addSlides(h.root, '03 Lean startup.pdf', SLIDES['03 Lean startup.pdf']!)
    const withoutPaper = await estimateOf()
    await writeFile(
      join(h.root, 'course', 'exams', 'Summer 2026.pdf'),
      await makePdf([['Exam Summer 2026', `1) ${QUESTION}`]]),
    )
    const withPaper = await estimateOf()
    const events = await run(
      { type: 'build', course: 'course' },
      { script: withSecondPaper, price },
    )

    if (withoutPaper.type !== 'estimate' || withPaper.type !== 'estimate')
      throw new Error('No estimate')
    expect(withPaper.costUsd).toBeGreaterThan(withoutPaper.costUsd)
    expect(events.find((e) => e.type === 'estimate')).toEqual(withPaper)
    expect(
      h.model.requests
        .filter((r) => r.context.startsWith('Exam paper:'))
        .map((r) => r.context.split('\n')[0]),
    ).toEqual(['Exam paper: Summer 2026'])

    const sorting = calls('map').find((r) => r.prompt.includes('Sort the questions into families'))!
    expect(sorting.prompt).toContain(QUESTION)
    expect(sorting.prompt).not.toContain('Knight')
    expect(sorting.prompt).not.toContain('Kickstarter')
    expect(sorting.prompt).toContain('Lecture 3 Lean startup')
    expect(sorting.prompt).not.toContain('Lecture 1')

    const { papers } = await json<{ papers: { file: string; questions: unknown[] }[] }>(
      'exams.json',
    )
    expect(papers.map((p) => [p.file, p.questions.length])).toEqual([
      ['Winter 2025-26.pdf', 2],
      ['Summer 2026.pdf', 1],
    ])
    expect(
      (await cards('03')).filter((c) => c.fields.Asked === '1x').map((c) => c.fields.Front),
    ).toEqual(['Lean startup: why test early?'])
    const decisions = await json<Decision[]>('decisions.json')
    expect(decisions.filter((d) => d.kind === 'exams').map((d) => d.text)).toEqual([
      expect.stringContaining('2 questions from 1 past papers'),
      expect.stringContaining('1 questions from 1 past papers came down to 1 questions'),
    ])
  })
})

describe('stopped builds and factless lectures', () => {
  it('defers saving exams.json until the whole build succeeds', async () => {
    await courseOf('01 Risk.pdf', '02 Effectuation.pdf')
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'), await makePdf([EXAM]))
    await run({ type: 'build', course: 'course', capUsd: 0.35 }, onlyLecture2Costs(0.2))
    expect((await json<{ lectures: unknown[] }>('course.json')).lectures).toHaveLength(1)
    await expect(readFile(join(h.root, 'course', 'exams.json'))).rejects.toThrow()

    const again: Event[] = await run({ type: 'build', course: 'course' })
    expect(again.at(-1)).toMatchObject({ type: 'built', lectures: [{ number: 2 }] })
    expect(calls('read').some((r) => r.context.startsWith('Exam paper:'))).toBe(true)
    expect((await json<{ papers: unknown[] }>('exams.json')).papers).toHaveLength(1)
  })

  it('builds a factless lecture when past exam questions land in it', async () => {
    await courseOf()
    await addSlides(h.root, '01 Welcome.pdf', [['Welcome'], ['Organisation'], ['Questions']])
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'), await makePdf([EXAM]))
    const events = await run(
      { type: 'build', course: 'course', goal: 'pass' },
      {
        script: (r) =>
          r.task === 'map' && r.context.startsWith('Lecture file:')
            ? { title: 'Welcome', topics: [], repeats: [] }
            : script(r),
      },
    )
    expect(events.at(-1)).toMatchObject({ type: 'built', lectures: [{ number: 1 }] })
    const lecture = await json<Lecture>('lectures/01/lecture.json')
    expect(lecture.topics.flatMap((t) => t.concepts).map((c) => c.name)).toEqual([
      'risk',
      'Kickstarter',
    ])
    expect(await cards('01')).toHaveLength(2)
  })
})
