import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { scriptedModel } from '../src/adapters/fake.ts'
import type { Decision, Event, Lecture } from '../src/api.ts'
import type { ModelRequest } from '../src/ports.ts'
import { ask } from '../src/decide.ts'
import { estimate } from '../src/cost.ts'
import { answerPrompt } from '../src/exams.ts'
import { decisions, EXAM, EXAM_GAP, script, SLIDES } from './fixtures.ts'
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
    expect(exam.map((c) => [c.fields.Front, c.fields.Source, c.fields.Part])).toEqual([
      ['Knight (1921): how is risk defined?', 'Lecture 1, slide 2; past exams', ''],
      [
        'Kickstarter: when does a project get its money?',
        'Past exams; the answer is not on the slides',
        'not on slides',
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
  const withSecondPaper = (req: ModelRequest): unknown => {
    if (req.context.startsWith('Exam paper: Summer 2026'))
      return { questions: [{ number: '1', text: QUESTION }] }
    if (req.prompt.includes('Sort the questions into families')) {
      return {
        families: [
          { question: QUESTION, members: ['Q1'], lecture: 3, concept: 'entrepreneurial risk' },
        ],
      }
    }
    if (req.prompt.startsWith('A question past exams'))
      return { standalone: true, answer: ANSWER, items: 0, slide: 2, fromSlides: true }
    if (req.task === 'fill' && req.prompt.includes(`Fact to test: ${ANSWER}`)) {
      return {
        cards: req.prompt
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
                  ...(script({ ...req, prompt: `Fact to test: ${block}` }) as { cards: object[] })
                    .cards[0],
                  card: String(i + 1),
                },
          ),
      }
    }
    return script(req)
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
    expect((await run({ type: 'build', course: 'course' })).at(-1)).toMatchObject({
      type: 'built',
      lectures: [{ number: 2 }],
    })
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
    expect(
      (await json<Lecture>('lectures/01/lecture.json')).topics
        .flatMap((t) => t.concepts)
        .map((c) => c.name),
    ).toEqual(['risk', 'Kickstarter'])
    expect(await cards('01')).toHaveLength(2)
  })

  it('drops exam scenario tasks when standalone is false and records the skip', async () => {
    const scenarioQ = 'Was verhindert, die vier Fehler einer SQL-Anfrage anzugeben?'
    const recallQ = 'What is risk according to Knight (1921)?'
    await courseOf('01 Risk.pdf')
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(
      join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'),
      await makePdf([['Exam', `1) ${recallQ}`, `2) ${scenarioQ}`]]),
    )
    await run(
      { type: 'build', course: 'course', goal: 'pass' },
      {
        script: (req) => {
          if (req.context.startsWith('Exam paper:')) {
            return {
              questions: [
                { number: '1', text: recallQ },
                { number: '2', text: scenarioQ },
              ],
            }
          }
          if (req.prompt.includes('Sort the questions into families')) {
            return {
              families: [
                { question: recallQ, members: ['Q1'], lecture: 1, concept: 'risk' },
                { question: scenarioQ, members: ['Q2'], lecture: 1, concept: 'risk' },
              ],
            }
          }
          if (req.prompt.startsWith('A question past exams') && req.prompt.includes(scenarioQ)) {
            return { standalone: false, answer: '', items: 0, slide: 0, fromSlides: false }
          }
          return script(req)
        },
      },
    )
    const all = await cards('01')
    expect(all.filter((c) => c.fields.Asked === '1x')).toHaveLength(1)
    const decisions = await json<Decision[]>('decisions.json')
    expect(decisions).toContainEqual({
      lecture: null,
      kind: 'exams',
      text: '2 questions from 1 past papers came down to 1 questions that get a card first. The slides answer 1 of them; 0 the model answered from what it knows, and those cards say so. 1 depended on an exam scenario and were left out.',
    })
  })

  it('drops exam cards that need paper context after the question-only predicate', async () => {
    await courseOf('01 Risk.pdf')
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'), await makePdf([EXAM]))
    await run(
      { type: 'build', course: 'course', goal: 'pass' },
      {
        decide: (question, req) => {
          if (
            question.type === 'predicate' &&
            question.statement.startsWith('Reading only the question above')
          ) {
            return {
              type: 'predicate',
              probability: req.context.includes('Kickstarter') ? 0.9 : 0.02,
            }
          }
          return decisions(question, req)
        },
      },
    )
    const exam = (await cards('01')).filter((c) => c.fields.Asked === '1x')
    expect(exam.map((c) => c.fields.Front)).toEqual(['Knight (1921): how is risk defined?'])
    const lecture = await json<Lecture>('lectures/01/lecture.json')
    expect(lecture.dropped).toContainEqual({
      concept: 'Kickstarter',
      role: 'definition',
      front: 'Kickstarter: when does a project get its money?',
      problems: [
        'this exam card depends on an unseen scenario, query, or options list from the paper',
      ],
    })
  })

  it('keeps course examples, included MCQ options, and general comparisons standalone', () => {
    const prompt = answerPrompt({
      question:
        'According to Jason Huang, what is the role of a manager? A) Allocate resources B) Spot opportunities',
      papers: 1,
      lecture: 7,
      concept: 'manager roles',
    })
    expect(prompt).toContain('case, company, or person taught in the lecture slides')
    expect(prompt).toContain('multiple-choice question whose options are included in the question')
    expect(prompt).toContain('ONLY when the question depends on missing')

    const predicate = ask.needsExamContext()
    expect(predicate.type).toBe('predicate')
    if (predicate.type === 'predicate') {
      expect(predicate.statement).toContain(
        'Questions about a named course example, company, author, or speaker',
      )
      expect(predicate.statement).toContain('general comparisons across groups')
    }
  })

  it('routes standalone off-slide exam questions to examModel and increases estimate', async () => {
    const upgradedAnswer =
      'Kickstarter releases pledged funds only when the campaign reaches its goal.'
    const terra = scriptedModel(() => ({
      standalone: true,
      answer: upgradedAnswer,
      items: 0,
      slide: 0,
      fromSlides: true,
    }))
    Object.assign(terra, { price: { input: 1, cachedInput: 0.05, output: 5, fast: 2 } })

    await courseOf('01 Risk.pdf')
    await mkdir(join(h.root, 'course', 'exams'), { recursive: true })
    await writeFile(
      join(h.root, 'course', 'exams', 'Winter 2025-26.pdf'),
      await makePdf([
        [
          'Exam',
          '1) What is risk according to Knight (1921)?',
          '2) When does Kickstarter release the money?',
          '3) Unseen scenario Q3',
        ],
      ]),
    )
    const events = await run(
      { type: 'build', course: 'course', goal: 'pass' },
      {
        examModel: terra,
        script: (req) => {
          if (req.context.startsWith('Exam paper:')) {
            return {
              questions: [
                { number: '1', text: 'What is risk according to Knight (1921)?' },
                { number: '2', text: 'When does Kickstarter release the money?' },
                { number: '3', text: 'Unseen scenario Q3' },
              ],
            }
          }
          if (req.prompt.includes('Sort the questions into families')) {
            return {
              families: [
                {
                  question: 'What is risk according to Knight (1921)?',
                  members: ['Q1'],
                  lecture: 1,
                  concept: 'risk',
                },
                {
                  question: 'When does Kickstarter release the money?',
                  members: ['Q2'],
                  lecture: 1,
                  concept: 'Kickstarter',
                },
                { question: 'Unseen scenario Q3', members: ['Q3'], lecture: 1, concept: 'risk' },
              ],
            }
          }
          if (
            req.prompt.startsWith('A question past exams') &&
            req.prompt.includes('Unseen scenario Q3')
          ) {
            return { standalone: false, answer: '', items: 0, slide: 0, fromSlides: false }
          }
          if (
            req.prompt.startsWith('A question past exams') &&
            req.prompt.includes('Kickstarter')
          ) {
            return { standalone: true, answer: '', items: 0, slide: 0, fromSlides: false }
          }
          if (req.task === 'fill' && req.prompt.includes(`Fact to test: ${upgradedAnswer}`)) {
            return {
              cards: [
                {
                  card: '1',
                  cardType: 'definition',
                  question: 'Kickstarter: when does a campaign receive funds?',
                  answer: 'Only when ==it reaches its funding goal==.',
                  extra: '',
                },
              ],
            }
          }
          return script(req)
        },
      },
    )
    expect(terra.requests).toHaveLength(1)
    expect(terra.requests[0]!.prompt).toContain('When does Kickstarter release the money?')
    expect(terra.requests[0]!.prompt).toContain('The slides above did not answer this question.')
    expect(terra.requests[0]!.images).toEqual([])
    expect(terra.requests[0]!.context).not.toContain('(see the picture of this slide)')

    const kickstarter = (await json<Lecture>('lectures/01/lecture.json')).topics
      .flatMap((t) => t.concepts)
      .find((c) => c.name === 'Kickstarter')!
    expect(kickstarter.facts[0]!.text).toBe(upgradedAnswer)
    expect(kickstarter.facts[0]!.exam).toEqual({
      question: 'When does Kickstarter release the money?',
      papers: 1,
      fromSlides: false,
    })
    const card = (await cards('01')).find((c) => c.concept.name === 'Kickstarter')!
    expect(card.fields.Front).toBe('Kickstarter: when does a campaign receive funds?')
    expect(card.fields.Part).toBe('not on slides')

    const baseEstimate = events.find(
      (e): e is Extract<Event, { type: 'estimate' }> => e.type === 'estimate',
    )!
    const lunaPrice = { input: 0.1, cachedInput: 0.01, output: 0.5, fast: 2 }
    const withoutExamModel = estimate(
      [{ chars: 1000, slides: 5, images: 0 }],
      'pass',
      { model: lunaPrice, decisions: { input: 0.1 } },
      { papers: 1, chars: 500 },
    )
    const withExamModel = estimate(
      [{ chars: 1000, slides: 5, images: 0 }],
      'pass',
      { model: lunaPrice, examModel: terra.price, decisions: { input: 0.1 } },
      { papers: 1, chars: 500 },
    )
    expect(withExamModel.costUsd).toBeGreaterThan(withoutExamModel.costUsd)
    expect(baseEstimate.costUsd).toBeGreaterThan(0)
    expect(EXAM_GAP).not.toBe(upgradedAnswer)
  })
})
