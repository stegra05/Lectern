import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { offlineDecisions, offlineModel } from '../src/adapters/offline.ts'
import {
  type CourseState,
  type CourseSummary,
  type DecisionsPort,
  EngineError,
  type ModelPort,
} from '../src/api.ts'
import { validateDraft } from '../src/cards/validate.ts'
import { ProviderError } from '../src/errors.ts'
import { SLIDES } from './fixtures.ts'
import { offlineEnv } from './harness.ts'
import { encryptedPdf, makePdf, truncatedPdf } from './helpers.ts'

const env = offlineEnv()
const { run, only } = env
const pdfs = new Map<string, Uint8Array>()
const upload = (...names: string[]) => names.map((name) => ({ name, data: pdfs.get(name)! }))

describe('a course from creation to its cards, through the boundary only, with the offline models', () => {
  let state: CourseState
  const id = 'entrepreneurship-ws26'

  beforeAll(async () => {
    await env.reset()
    for (const [name, slides] of Object.entries(SLIDES)) pdfs.set(name, await makePdf(slides))
  })

  it('creates, lists, and adds PDFs with folder disambiguation and validation', async () => {
    expect(
      await only({ type: 'create', name: 'Entrepreneurship WS26', goal: 'top' }, 'created'),
    ).toEqual({ type: 'created', course: id })
    expect((await only({ type: 'create', name: 'Entrepreneurship WS26' }, 'created')).course).toBe(
      `${id}-2`,
    )
    const empty: CourseSummary = {
      id: '',
      name: 'Entrepreneurship WS26',
      goal: 'good',
      built: [],
      pending: [],
      cards: 0,
    }
    expect(await only({ type: 'courses' }, 'courses')).toEqual({
      type: 'courses',
      courses: [
        { ...empty, id, goal: 'top' },
        { ...empty, id: `${id}-2` },
      ],
    })
    expect(
      await only(
        { type: 'add', course: id, files: upload('01 Risk.pdf', '02 Effectuation.pdf') },
        'added',
      ),
    ).toEqual({
      type: 'added',
      course: id,
      added: [
        { file: '01 Risk.pdf', to: 'slides' },
        { file: '02 Effectuation.pdf', to: 'slides' },
      ],
      left: [],
    })
    expect(await readdir(join(env.root, id, 'slides'))).toEqual([
      '01 Risk.pdf',
      '02 Effectuation.pdf',
    ])
    const course = (await only({ type: 'course', course: id }, 'course')).course
    expect(course.pending).toEqual([
      { file: '01 Risk.pdf', number: 1, title: 'Risk', slides: 5 },
      { file: '02 Effectuation.pdf', number: 2, title: 'Effectuation', slides: 4 },
    ])
    expect(
      await only(
        {
          type: 'add',
          course: id,
          files: upload('03 Lean startup.pdf', '01 Risk.pdf'),
          to: 'slides',
        },
        'failed',
      ),
    ).toEqual({
      type: 'failed',
      message: 'The course already has a file named 01 Risk.pdf.',
      fix: 'Rename the new file, then add it again.',
    })
    expect(
      await only(
        {
          type: 'add',
          course: id,
          files: [{ name: 'notes.pdf', data: new TextEncoder().encode('just text') }],
          to: 'slides',
        },
        'failed',
      ),
    ).toMatchObject({ message: 'notes.pdf is not a PDF.' })
    expect(
      await only(
        { type: 'add', course: 'nowhere', files: upload('03 Lean startup.pdf') },
        'failed',
      ),
    ).toMatchObject({ message: 'No course found in nowhere.' })
    expect(await readdir(join(env.root, id, 'slides'))).toHaveLength(2)

    const nested = [
      { name: 'Course/Week 1/slides.pdf', data: pdfs.get('01 Risk.pdf')! },
      { name: 'Course/Week 2/slides.pdf', data: pdfs.get('02 Effectuation.pdf')! },
      { name: 'Course/Week 2/Pivots.pdf', data: pdfs.get('04 Pivot.pdf')! },
    ]
    expect(
      (await only({ type: 'add', course: `${id}-2`, files: nested }, 'added')).added.map(
        (a) => a.file,
      ),
    ).toEqual(['Week 1 slides.pdf', 'Week 2 slides.pdf', 'Pivots.pdf'])
  })

  it('adds past exam papers, renders slides, and builds offline cards', async () => {
    const paper = await makePdf([
      ['Exam Winter 2025/26', '1) What is risk according to Knight (1921)?'],
    ])
    expect(
      await only(
        {
          type: 'add',
          course: id,
          files: [{ name: 'Winter 2025-26.pdf', data: paper }],
          to: 'exams',
        },
        'added',
      ),
    ).toEqual({
      type: 'added',
      course: id,
      added: [{ file: 'Winter 2025-26.pdf', to: 'exams' }],
      left: [],
    })
    expect(
      await only(
        { type: 'add', course: id, files: [{ name: '01 Risk.pdf', data: paper }], to: 'exams' },
        'failed',
      ),
    ).toMatchObject({
      message: 'The course already has a file named 01 Risk.pdf.',
    })
    const slideEvent = await only({ type: 'slide', course: id, lecture: 2, slide: 3 }, 'slide')
    expect(slideEvent.png.startsWith('iVBORw0KGgo')).toBe(true)
    expect(await only({ type: 'slide', course: id, lecture: 2, slide: 9 }, 'failed')).toMatchObject(
      { message: 'Lecture 2 has no slide 9.' },
    )
    expect(await only({ type: 'slide', course: id, lecture: 7, slide: 1 }, 'failed')).toMatchObject(
      { message: 'The course has no lecture 7.' },
    )

    const events = await run({ type: 'build', course: id })
    expect(events.at(-1)).toMatchObject({
      type: 'built',
      lectures: [
        { number: 1, title: 'Entrepreneurship', concepts: 4 },
        { number: 2, title: 'Effectuation', concepts: 3 },
      ],
      dropped: 0,
    })
    state = (await only({ type: 'course', course: id }, 'course')).course
    expect(state.lectures.reduce((sum, l) => sum + l.cards, 0)).toBeGreaterThanOrEqual(14)
    expect(state.exams).toEqual([{ file: 'Winter 2025-26.pdf', questions: 1 }])
    expect(state.decisions[0]).toEqual({
      lecture: null,
      kind: 'goal',
      text: 'Goal "top grade": the facts worth most get a card, at most 1.8 per slide.',
    })
    expect(state.lectures[0]!.topics[0]!.concepts[0]).toMatchObject({
      id: 'risk-knight-1921',
      name: 'Risk (Knight 1921)',
      slides: [2],
      cards: 3,
    })

    const { cards } = await only({ type: 'cards', course: id, lecture: 1 }, 'cards')
    expect(cards.length).toBe(state.lectures[0]!.cards)
    expect(cards[0]!.fields).toMatchObject({
      Asked: '1x',
      Source: 'Past exams; the answer is not on the slides',
      Slide: '',
    })
    expect(cards[1]).toMatchObject({ id: '01-risk-knight-1921-definition-2', slide: 2 })
    expect(cards[1]!.fields).toMatchObject({
      Front: 'Risk (Knight 1921): how does the statement beginning "An outcome whose" go on?',
      Back: 'An outcome whose probability can be calculated <mark>or known</mark>',
      Source: 'Lecture 1, slide 2',
      Asked: '',
    })
    expect(cards[2]!.fields).toMatchObject({
      Role: 'reverse',
      Back: '<mark>Risk (Knight 1921)</mark>',
      Typed: '',
    })
  })

  it('builds added lecture, enforces missing-course and path traversal errors', async () => {
    await run({ type: 'add', course: id, files: upload('03 Lean startup.pdf') })
    expect((await only({ type: 'courses' }, 'courses')).courses[0]).toMatchObject({
      built: [1, 2],
      pending: [3],
    })
    await run({ type: 'build', course: id })
    const built = (await only({ type: 'course', course: id }, 'course')).course
    expect(built.lectures.map((l) => l.number)).toEqual([1, 2, 3])
    expect(built.pending).toEqual([])
    expect(built.runs).toHaveLength(2)
    expect(
      (await only({ type: 'slide', course: id, lecture: 3, slide: 1 }, 'slide')).png.length,
    ).toBeGreaterThan(1000)
    expect(await only({ type: 'course', course: 'nowhere' }, 'failed')).toEqual({
      type: 'failed',
      message: 'No course found in nowhere.',
      fix: 'Create the course first.',
    })
    expect(await only({ type: 'cards', course: 'nowhere', lecture: 1 }, 'failed')).toMatchObject({
      type: 'failed',
    })
    expect(await only({ type: 'course', course: '../outside' }, 'failed')).toMatchObject({
      message: 'Path outside the course library: ../outside/course.json',
    })
  })
})

describe('a whole course folder, added at once, moved or taken out', () => {
  const course = 'messy-folder'
  const exam2019 = makePdf([['Exam 2019', '1) What is risk?']])
  const files = async () => [
    { name: 'Course/Week 1/Introduction.pdf', data: pdfs.get('01 Risk.pdf')! },
    { name: 'Course/Altklausuren/2019.pdf', data: await exam2019 },
    { name: 'Course/Altklausuren/Copy of 2019.pdf', data: await exam2019 },
    {
      name: 'Course/Übungen/Blatt 1.pdf',
      data: await makePdf([['Exercise 1', 'Name three risks']]),
    },
    { name: 'Course/Scan.pdf', data: await makePdf([[]]) },
    { name: 'Course/Broken.pdf', data: new TextEncoder().encode('%PDF and then nothing') },
    { name: 'Course/notes.txt.pdf', data: new TextEncoder().encode('just text') },
    { name: 'Course/Projekt/.venv/lib/icon.pdf', data: pdfs.get('01 Risk.pdf')! },
  ]

  beforeAll(async () => {
    expect((await only({ type: 'create', name: 'Messy folder' }, 'created')).course).toBe(course)
  })

  it('sorts slides and exams, deduplicates on re-add, moves and removes unbuilt files', async () => {
    expect(await only({ type: 'add', course, files: await files() }, 'added')).toEqual({
      type: 'added',
      course,
      added: [
        { file: 'Introduction.pdf', to: 'slides' },
        { file: '2019.pdf', to: 'exams' },
      ],
      left: [
        { path: 'Course/Altklausuren/Copy of 2019.pdf', why: 'already', kind: null },
        { path: 'Course/Broken.pdf', why: 'damaged', kind: null },
        { path: 'Course/notes.txt.pdf', why: 'damaged', kind: null },
        { path: 'Course/Übungen/Blatt 1.pdf', why: 'kind', kind: 'exercise' },
        { path: 'Course/Scan.pdf', why: 'unsure', kind: null },
      ],
    })
    const asked: string[] = []
    const offline = offlineDecisions()
    const decisions: DecisionsPort = {
      ...offline,
      decide: (req) => (asked.push(req.context), offline.decide(req)),
    }
    const { added, left } = await only({ type: 'add', course, files: await files() }, 'added', {
      decisions,
    })
    expect(added).toEqual([])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('File: Course/Scan.pdf')
    expect(left.filter((l) => l.why === 'already')).toHaveLength(3)

    expect(
      await only({ type: 'move', course, file: 'Introduction.pdf', to: 'exams' }, 'moved'),
    ).toEqual({ type: 'moved', course, file: 'Introduction.pdf', to: 'exams' })
    expect(
      await only({ type: 'move', course, file: 'Introduction.pdf', to: 'exams' }, 'failed'),
    ).toMatchObject({ message: 'The course has no lecture named Introduction.pdf.' })
    expect(
      await only({ type: 'move', course, file: 'Introduction.pdf', to: 'out' }, 'moved'),
    ).toEqual({ type: 'moved', course, file: 'Introduction.pdf', to: 'out' })
    expect(
      await only({ type: 'move', course, file: 'Introduction.pdf', to: 'out' }, 'failed'),
    ).toMatchObject({ message: 'The course has no file named Introduction.pdf.' })
    expect(
      (await only({ type: 'add', course, files: (await files()).slice(0, 1) }, 'added')).added,
    ).toEqual([{ file: 'Introduction.pdf', to: 'slides' }])

    expect(
      await only(
        { type: 'move', course: 'entrepreneurship-ws26', file: '01 Risk.pdf', to: 'exams' },
        'failed',
      ),
    ).toMatchObject({
      message: '01 Risk.pdf has cards already, so it cannot move.',
    })
    for (const file of ['01 Risk.pdf', 'Winter 2025-26.pdf']) {
      expect(
        await only({ type: 'move', course: 'entrepreneurship-ws26', file, to: 'out' }, 'failed'),
      ).toMatchObject({
        message: `${file} has cards already, so it stays in the course.`,
      })
    }
  })
})

describe('failing sort, case-insensitive folder safety and damaged courses', () => {
  it('handles rejected sort vs key failure cleanly', async () => {
    const course = 'failing-sort'
    const failing = (text: string, error: Error): DecisionsPort => {
      const offline = offlineDecisions()
      return {
        ...offline,
        decide: (req) => (req.context.includes(text) ? Promise.reject(error) : offline.decide(req)),
      }
    }
    const files = [
      { name: 'Course/Introduction.pdf', data: pdfs.get('01 Risk.pdf')! },
      { name: 'Course/2019.pdf', data: await makePdf([['Exam 2019', '1) What is risk?']]) },
    ]
    await only({ type: 'create', name: 'Failing sort' }, 'created')
    const rejected = new ProviderError('OpenAI rejected the request: Bad image.', '', 'rejected')
    expect(
      await only({ type: 'add', course, files }, 'added', {
        decisions: failing('Exam 2019', rejected),
      }),
    ).toEqual({
      type: 'added',
      course,
      added: [{ file: 'Introduction.pdf', to: 'slides' }],
      left: [{ path: 'Course/2019.pdf', why: 'unsure', kind: null }],
    })
    const key = new ProviderError('OpenAI rejected the API key.', 'Check the key.', 'key')
    expect(
      await only(
        {
          type: 'add',
          course,
          files: [{ name: 'Course/L2.pdf', data: pdfs.get('02 Effectuation.pdf')! }],
        },
        'failed',
        { decisions: failing('', key) },
      ),
    ).toEqual({
      type: 'failed',
      message: 'OpenAI rejected the API key.',
      fix: 'Check the key in OPENAI_API_KEY, then add the files again.',
      reason: 'key',
    })
    expect(await readdir(join(env.root, course, 'slides'))).toEqual(['Introduction.pdf'])
  })

  it('never overwrites case-variant manual folders and names damaged course files', async () => {
    const local = offlineEnv()
    const { root: library } = await local.reset('mixed')
    const held = '{"format": 1, "name": "Econ", "goal": "good", "lectures": []}\n'
    await mkdir(join(library, 'Econ'), { recursive: true })
    await writeFile(join(library, 'Econ', 'course.json'), held)
    expect(await local.run({ type: 'create', name: 'Econ' })).toEqual([
      { type: 'created', course: 'econ-2' },
    ])
    expect(await readFile(join(library, 'Econ', 'course.json'), 'utf8')).toBe(held)

    for (const name of ['Cut', 'Sent']) await local.last({ type: 'create', name })
    await writeFile(join(library, 'cut', 'course.json'), '{"format": 1, "na')
    await writeFile(join(library, 'sent', 'anki.json'), '{"notes": {"01-')
    expect(await local.last({ type: 'course', course: 'cut' })).toMatchObject({
      message: 'The file cut/course.json in your course library is damaged and cannot be read.',
    })
    expect(await local.last({ type: 'course', course: 'sent' })).toMatchObject({
      message: 'The file sent/anki.json in your course library is damaged and cannot be read.',
    })
  })
})

describe('PDFs that cannot be read, billed failures and offline model', () => {
  it('names unreadable PDFs across shelf, sort, open, estimate, build and move', async () => {
    const local = offlineEnv()
    const library = (await local.reset('unreadable')).root
    const course = 'unreadable'
    const locked = await encryptedPdf([['Exam 2020', '1) What is risk?']])
    const cut = await truncatedPdf(SLIDES['02 Effectuation.pdf']!)
    let asked = 0
    const decisions: DecisionsPort = {
      ...offlineDecisions(),
      decide: (req) => ((asked += 1), offlineDecisions().decide(req)),
    }
    const go = (cmd: unknown) => local.last(cmd, { decisions })
    await go({ type: 'create', name: 'Unreadable' })
    expect(
      await go({
        type: 'add',
        course,
        files: [{ name: 'Exam 2020.pdf', data: locked }],
        to: 'exams',
      }),
    ).toMatchObject({
      message: 'Exam 2020.pdf is protected by a password, so Lectern cannot read it.',
    })
    expect(
      await go({
        type: 'add',
        course,
        files: [{ name: '02 Effectuation.pdf', data: cut }],
        to: 'slides',
      }),
    ).toMatchObject({
      message: '02 Effectuation.pdf is damaged, so Lectern cannot read it.',
    })
    expect(
      await go({
        type: 'add',
        course,
        files: [
          { name: 'C/E.pdf', data: locked },
          { name: 'C/C.pdf', data: cut },
        ],
      }),
    ).toEqual({
      type: 'added',
      course,
      added: [],
      left: [
        { path: 'C/E.pdf', why: 'password', kind: null },
        { path: 'C/C.pdf', why: 'damaged', kind: null },
      ],
    })
    expect(asked).toBe(0)

    await go({ type: 'add', course, files: upload('01 Risk.pdf'), to: 'slides' })
    await writeFile(join(library, course, 'slides', '02 Effectuation.pdf'), cut)
    await writeFile(join(library, course, 'slides', '03 Locked.pdf'), locked)
    await mkdir(join(library, course, 'exams'))
    await writeFile(join(library, course, 'exams', 'Exam 2020.pdf'), locked)
    await writeFile(join(library, course, 'exams', 'Exam 2021.pdf'), cut)
    let opened = (await go({ type: 'course', course })) as Extract<
      Awaited<ReturnType<typeof go>>,
      { type: 'course' }
    >
    expect(opened.course.pending).toEqual([
      { file: '01 Risk.pdf', number: 1, title: 'Risk', slides: 5 },
      {
        file: '02 Effectuation.pdf',
        number: 2,
        title: 'Effectuation',
        slides: 0,
        unreadable: 'damaged',
      },
      { file: '03 Locked.pdf', number: 3, title: 'Locked', slides: 0, unreadable: 'password' },
    ])
    expect(opened.course.exams).toEqual([
      { file: 'Exam 2020.pdf', questions: null, unreadable: 'password' },
      { file: 'Exam 2021.pdf', questions: null, unreadable: 'damaged' },
    ])
    expect(await go({ type: 'slide', course, lecture: 3, slide: 1 })).toMatchObject({
      message: '03 Locked.pdf is protected by a password, so Lectern cannot read it.',
    })
    expect(await go({ type: 'estimate', course })).toMatchObject({
      lectures: 1,
      unreadable: [
        { file: '02 Effectuation.pdf', why: 'damaged' },
        { file: '03 Locked.pdf', why: 'password' },
        { file: 'Exam 2020.pdf', why: 'password' },
        { file: 'Exam 2021.pdf', why: 'damaged' },
      ],
    })
    expect(await go({ type: 'build', course, capUsd: 1 })).toMatchObject({
      type: 'built',
      lectures: [{ number: 1 }],
    })
    expect(await go({ type: 'build', course, capUsd: 1 })).toMatchObject({
      message: '02 Effectuation.pdf is damaged, so Lectern cannot read it.',
    })
    for (const file of ['02 Effectuation.pdf', 'Exam 2021.pdf'])
      await go({ type: 'move', course, file, to: 'out' })
    opened = (await go({ type: 'course', course })) as Extract<
      Awaited<ReturnType<typeof go>>,
      { type: 'course' }
    >
    expect(opened.course.pending).toMatchObject([
      { file: '03 Locked.pdf', number: 3, unreadable: 'password' },
    ])
    expect(opened.course.exams.map((p) => p.file)).toEqual(['Exam 2020.pdf'])
  })

  it('records failed run cost and validates offline model output', async () => {
    const local = offlineEnv()
    await local.reset('failing')
    const model: ModelPort = {
      model: 'billed',
      price: { input: 0, cachedInput: 0, output: 0, fast: 1 },
      complete(req) {
        req.onUsage({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, costUsd: 0.01 })
        return Promise.reject(new EngineError('The model ran out of room.', 'Split the lecture.'))
      },
    }
    await local.run({ type: 'create', name: 'Failing' })
    await local.run({
      type: 'add',
      course: 'failing',
      files: [{ name: '01 Risk.pdf', data: await makePdf(SLIDES['01 Risk.pdf']!) }],
      to: 'slides',
    })
    expect(
      await local.last({ type: 'build', course: 'failing', capUsd: 1 }, { model }),
    ).toMatchObject({ type: 'failed', message: 'The model ran out of room.' })
    const failedCourse = (await local.only({ type: 'course', course: 'failing' }, 'course')).course
    expect(failedCourse.lectures).toEqual([])
    expect(failedCourse.runs).toMatchObject([{ run: 1, failed: true, calls: 1, costUsd: 0.01 }])

    const reply = await offlineModel().complete({
      onUsage: () => undefined,
      task: 'fill',
      system: '',
      context: '',
      images: [],
      prompt:
        'Concept: risk\n\nFact to test: An outcome whose probability can be calculated or known (slide 2)\nCard type: definition. What a term means.',
      schema: {
        type: 'object',
        properties: {
          cards: {
            items: {
              anyOf: [
                {
                  properties: {
                    cardType: { enum: ['definition'] },
                    question: {},
                    answer: {},
                    extra: {},
                  },
                },
              ],
            },
          },
        },
      },
      effort: 'low',
    })
    const form = (reply as { cards: { cardType: string; question: string; answer: string }[] })
      .cards[0]!
    expect(form.cardType).toBe('definition')
    expect(
      validateDraft(
        {
          concept: 'risk',
          role: 'definition',
          slide: 2,
          front: form.question,
          answers: [form.answer],
          labels: [],
          extra: '',
          code: '',
        },
        { slides: [2], slideText: () => '', seenAsImage: () => false },
      ),
    ).toEqual([])
    const started = Date.now()
    await offlineDecisions(40).decide({
      context: '',
      images: [],
      questions: [],
      onUsage: () => undefined,
    })
    expect(Date.now() - started).toBeGreaterThanOrEqual(30)
  })
})
