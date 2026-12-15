import { existsSync } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  ProviderError,
  type CourseFile,
  type Decision,
  type Event,
  type Lecture,
  type Run,
} from '../src/api.ts'
import { script, SLIDES } from './fixtures.ts'
import { onlyLecture2Costs, pipeline } from './harness.ts'
import { addSlides, snapshot } from './helpers.ts'

const h = pipeline()
const { courseOf, run, json, cards, card, calls, about, text } = h

describe('building a course of two lectures, offline', () => {
  let events: Event[]
  beforeAll(async () => {
    await courseOf('01 Risk.pdf', '02 Effectuation.pdf')
    events = await run({ type: 'build', course: 'course' })
  })

  it('emits phases, estimate, progress and built summary in order', () => {
    expect(events.filter((e) => e.type === 'phase').map((e) => `${e.phase} ${e.status}`)).toEqual([
      'read started',
      'read done',
      'map started',
      'map done',
      'write started',
      'check started',
      'write done',
      'check done',
    ])
    expect(events.slice(0, 2)).toEqual([
      { type: 'phase', phase: 'read', status: 'started', total: 0 },
      {
        type: 'estimate',
        lectures: 2,
        slides: 9,
        cards: 9,
        costUsd: 0,
        costEur: 0,
        credits: 0,
        capUsd: 0.25,
        unreadable: [],
      },
    ])
    expect(events.at(-1)).toEqual({
      type: 'built',
      lectures: [
        { number: 1, title: 'Risk and uncertainty', concepts: 2, cards: 5 },
        { number: 2, title: 'Effectuation', concepts: 3, cards: 3 },
      ],
      cards: 8,
      dropped: 2,
      costUsd: 0,
      durationMs: expect.any(Number) as number,
    })
    for (const event of events) expect(JSON.parse(JSON.stringify(event))).toEqual(event)
    const checks = events.filter((e) => e.type === 'progress' && e.phase === 'check')
    expect(checks.map((e) => (e.type === 'progress' ? [e.done, e.total] : []))).toEqual([
      [4, 9],
      [6, 9],
      [7, 9],
      [9, 10],
      [9, 10],
    ])
    const steps = events.flatMap((e) =>
      e.type === 'progress' ? [`${e.phase} ${e.lecture ?? '-'}`] : [],
    )
    expect(steps.filter((s) => s.startsWith('map'))).toEqual(['map 1', 'map 2'])
    expect(new Set(steps.filter((s) => s.startsWith('write')))).toEqual(
      new Set(['write 1', 'write 2']),
    )
    expect(steps.filter((s) => s.startsWith('check')).every((s) => s === 'check -')).toBe(true)
  })

  it('writes course.json, lecture tree, leftOut and readable cards.yaml', async () => {
    expect(await json('course.json')).toEqual({
      format: 1,
      name: 'course',
      goal: 'good',
      lectures: [
        {
          number: 1,
          title: 'Risk and uncertainty',
          file: '01 Risk.pdf',
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
          slides: 5,
        },
        {
          number: 2,
          title: 'Effectuation',
          file: '02 Effectuation.pdf',
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
          slides: 4,
        },
      ],
    })
    const lecture = await json<Lecture>('lectures/01/lecture.json')
    expect(lecture).toMatchObject({
      number: 1,
      title: 'Risk and uncertainty',
      file: '01 Risk.pdf',
      slides: 5,
      dropped: [],
    })
    expect(lecture.topics).toEqual([
      {
        name: 'Knight',
        concepts: [
          {
            id: 'risk',
            name: 'risk',
            slides: [2],
            facts: [
              {
                text: 'Risk is an outcome whose probability can be calculated or known.',
                slide: 2,
                kind: 'definition',
                worth: 2,
              },
              {
                text: 'An outcome with a calculable probability is called risk.',
                slide: 2,
                kind: 'definition',
                worth: 2,
              },
              {
                text: 'Opening a hairdresser shop is an example of risk.',
                slide: 2,
                kind: 'case',
                worth: 2,
              },
            ],
          },
          {
            id: 'uncertainty',
            name: 'uncertainty',
            slides: [3, 5],
            facts: [
              {
                text: 'Uncertainty is an outcome whose probability cannot be calculated.',
                slide: 3,
                kind: 'definition',
                worth: 2,
              },
              {
                text: 'Risk can be insured, uncertainty cannot.',
                slide: 5,
                kind: 'contrast',
                worth: 2,
              },
            ],
          },
        ],
      },
    ])
    expect(lecture.leftOut).toEqual([
      { slide: 1, reason: 'No testable fact on this slide' },
      { slide: 4, reason: 'No testable fact on this slide' },
    ])
    expect((await readdir(join(h.root, 'course/lectures/01'))).sort()).toEqual([
      'cards.yaml',
      'lecture.json',
    ])
    expect((await text('lectures/01/cards.yaml')).split('\n').slice(0, 5)).toEqual([
      '- id: 01-risk-definition-1',
      '  slots:',
      '    role: definition',
      '    front: "Knight (1921): what is risk?"',
      '    answers:',
    ])
  })

  it('plans cards in code, calls read/map/worth/fill with right context, images and schemas', async () => {
    expect((await cards('01')).map((c) => c.id)).toEqual([
      '01-risk-definition-1',
      '01-risk-reverse-1',
      '01-risk-case-1',
      '01-uncertainty-definition-1',
      '01-uncertainty-contrast-1',
    ])
    const told = calls('fill').map((r) => r.prompt.match(/^Fact to test: /gm)!.length)
    expect(told.reduce((sum, n) => sum + n, 0)).toBe(9)
    expect(calls('fill')).toHaveLength(5)
    expect(Math.max(...told)).toBeLessThanOrEqual(3)
    expect(calls('read')).toHaveLength(9)
    const second = calls('read').find(
      (r) => r.context.startsWith('Lecture file: 01') && r.prompt.startsWith('Read slide 2 '),
    )!
    expect(second.shown!.map((i) => i.slide)).toEqual([2])
    expect(second.images).toEqual([])
    expect(calls('map')).toHaveLength(2)
    expect(calls('map')[0]!.prompt).toContain(
      'F1 (slide 2) risk: Risk is an outcome whose probability can be calculated or known.',
    )
    expect(calls('map')[0]!.images.map((i) => i.slide)).toEqual([1, 4])
    expect(calls('map')[0]!.images[0]!.png.startsWith('iVBORw0KGgo')).toBe(true)
    expect(calls('map')[0]!.context).toContain(
      '[1] Entrepreneurship / Lecture 1: Risk and uncertainty (see the picture of this slide)',
    )
    expect(calls('map')[1]!.images.map((i) => i.slide)).toEqual([1])
    for (const fill of calls('fill')) {
      expect(fill.context).toMatch(/^Lecture 0[12] /)
      expect(fill.effort).toBe('low')
      expect(fill.images).toEqual([])
      expect(fill.context).not.toContain('see the picture')
      const slides = [...fill.prompt.matchAll(/^Fact to test: .+ \(slide (\d+)\)$/gm)].map((m) =>
        Number(m[1]),
      )
      for (const img of fill.shown ?? []) expect(slides).toContain(img.slide)
    }
    const asked = h.decider.requests.filter((r) => r.context.startsWith('One fact taken'))
    expect(asked).toHaveLength(9)
    expect(asked[0]!.context.split('\n').slice(1)).toEqual([
      'Concept: risk',
      'Fact: Risk is an outcome whose probability can be calculated or known.',
    ])
    expect(asked.every((r) => r.questions.length === 1 && r.questions[0]!.type === 'score')).toBe(
      true,
    )
    const fill = calls('fill').find(about('Risk can be insured, uncertainty cannot.'))!
    type Forms = { properties: { cards: { items: { anyOf: { properties: object }[] } } } }
    const contrast = (fill.schema as Forms).properties.cards.items.anyOf.find((f) =>
      JSON.stringify(f).includes('"enum":["contrast"]'),
    )!
    expect(Object.keys(contrast.properties)).toEqual([
      'card',
      'cardType',
      'question',
      'sideA',
      'valueA',
      'sideB',
      'valueB',
      'extra',
    ])
    expect(JSON.stringify(fill.schema)).toContain('At most 20 words. Never a yes/no question.')
    expect(fill.prompt).toContain('Concept: uncertainty')
    expect(fill.prompt).toContain('Card type: contrast.')
    expect(fill.prompt).toContain('An example of this card type, from another course:')
    for (const req of h.model.requests) {
      expect(req.schema).toMatchObject({ type: 'object', additionalProperties: false })
      expect(JSON.stringify(req.schema)).not.toMatch(/\$schema|minimum|maximum|minLength|maxItems/)
    }
  })

  it('fills Q&A and cloze fields with slots, typing and provenance', async () => {
    expect((await card('01', '01-uncertainty-contrast-1')).fields).toEqual({
      Front: 'Risk versus uncertainty: how insurable is each?',
      Back: '<ul><li><mark>can be insured</mark></li><li><mark>cannot be insured</mark></li></ul>',
      Role: 'contrast',
      Slots: '<span>Risk</span><span>Uncertainty</span>',
      Code: '',
      Typed: '',
      Lecture: '01',
      Topic: 'Risk and uncertainty',
      Source: 'Lecture 1, slide 5',
      Asked: '',
      Part: '',
      Extra: '',
      Excerpt: 'Uncertainty cannot be insured because nobody can price it',
      Slide: '<img src="l01-s05.png">',
      Diagram: '',
      Key: 'uncertainty',
    })
    expect((await card('01', '01-risk-reverse-1')).fields).toMatchObject({
      Back: '<mark>Risk</mark>',
      Typed: '',
    })
    const cloze = await card('02', '02-effectual-principles-cloze-list-1')
    expect(cloze.slots.role).toBe('cloze-list')
    expect(cloze.fields).toEqual({
      Text: "Sarasvathy's effectual principles:<ul><li>{{c1::bird in hand}}</li><li>{{c2::affordable loss}}</li><li>{{c3::crazy quilt}}</li><li>{{c4::lemonade}}</li><li>{{c5::pilot in the plane}}</li></ul>",
      Role: 'cloze-list',
      Typed: '',
      Lecture: '02',
      Topic: 'Effectuation',
      Source: 'Lecture 2, slide 2',
      Asked: '',
      Part: '',
      Extra: '',
      Excerpt: 'Bird in hand Affordable loss',
      Slide: '<img src="l02-s02.png">',
      Diagram: '',
      Key: 'effectual principles',
    })
  })

  it('repairs, splits, drops duplicates/unfixables, and keeps recurring vocabulary', async () => {
    const repair = calls('repair').find(
      about('Uncertainty is an outcome whose probability cannot be calculated.'),
    )!
    expect(repair.prompt).toContain(
      '"question":"Is uncertainty an outcome whose probability cannot be calculated?"',
    )
    expect(repair.prompt).toContain('- front is a yes/no question; ask what, which, why or how')
    expect((await card('01', '01-uncertainty-definition-1')).fields).toMatchObject({
      Front: 'Knight (1921): what is uncertainty?',
      Back: 'An outcome whose <mark>probability cannot be calculated</mark>.',
      Extra: 'Example: a radically new product.',
    })
    expect(calls('split')).toHaveLength(1)
    expect(calls('split')[0]!.prompt).toContain('- the answer has 33 words; the limit is 25')
    expect(
      (await cards('02'))
        .filter((c) => c.concept.id === 'bird-in-hand')
        .map((c) => [c.id, c.fields.Front]),
    ).toEqual([
      ['02-bird-in-hand-definition-1', 'Bird in hand: what does a founder start from?'],
      ['02-bird-in-hand-definition-2', 'Bird in hand: what does a founder put first?'],
    ])
    expect(
      calls('repair').filter(about('Under bird in hand, means come first and goals follow.')),
    ).toHaveLength(2)
    const lec2 = await json<Lecture>('lectures/02/lecture.json')
    expect(lec2.dropped).toEqual([
      {
        concept: 'bird in hand',
        role: 'reverse',
        front: 'Which principle puts means before goals?',
        problems: ['the answer must be one term of at most 5 words'],
      },
      {
        concept: 'risk',
        role: 'definition',
        front: 'Knight (1921): what is risk?',
        problems: ['asks the same question as 01-risk-definition-1'],
      },
    ])
    expect(lec2.topics[0]!.concepts[2]).toMatchObject({ id: 'risk', name: 'risk', since: 1 })
    expect(
      calls('fill').filter(about('Risk is an outcome whose probability can be calculated.')),
    ).toHaveLength(1)
  })

  it('writes decisions.json and run timing/token metadata', async () => {
    expect(await json('decisions.json')).toEqual([
      {
        lecture: null,
        kind: 'goal',
        text: 'Goal "good grade": the facts worth most get a card, at most 1 per slide.',
      },
      {
        lecture: 1,
        kind: 'left-out',
        text: 'No cards for slides 1 and 4 in 01 Risk and uncertainty: no testable fact on this slide.',
      },
      {
        lecture: 2,
        kind: 'left-out',
        text: 'No cards for slide 1 in 02 Effectuation: no testable fact on this slide.',
      },
      {
        lecture: 2,
        kind: 'recurring',
        text: '"risk" comes up again in 02 Effectuation: one more card on top of lecture 01.',
      },
      {
        lecture: 2,
        kind: 'no-card',
        text: 'No card in 02 Effectuation for "risk": no card passed the checks.',
      },
      {
        lecture: 2,
        kind: 'dropped',
        text: '2 cards dropped in 02 Effectuation. The reasons are listed with the lecture.',
      },
    ])
    const record = await json<Run>('runs/001.json')
    expect(record).toMatchObject({
      run: 1,
      startedAt: '2026-11-14T00:00:01.000Z',
      model: 'scripted',
      decisionModel: 'scripted-decisions',
      goal: 'good',
      lectures: [1, 2],
      cards: 8,
      dropped: 2,
      calls: 20,
      decisions: 27,
      cachedInputTokens: 0,
      estimateUsd: 0,
      costUsd: 0,
      costEur: 0,
    })
    expect(Object.keys(record.steps).sort()).toEqual([
      'exams',
      'fill',
      'groups',
      'kinds',
      'organisation',
      'rewrite',
      'save',
      'slides',
      'worth',
    ])
    const slides = record.steps.slides!
    expect(slides.callMs).toBeGreaterThanOrEqual(slides.calls * 1000)
    expect(slides.slowestMs).toBeLessThanOrEqual(slides.callMs)
    expect(record.steps.save!.calls).toBe(0)
    for (const phase of ['read', 'map', 'write', 'check'] as const)
      expect(record.phaseMs[phase]).toBeGreaterThan(0)
    expect(record.inputTokens).toBeGreaterThan(0)
    expect(record.durationMs).toBeGreaterThan(0)
  })

  it('builds incrementally when a lecture is added, keeping existing files byte-identical, then no-ops', async () => {
    const before = await snapshot(join(h.root, 'course/lectures'))
    const decisionsBefore = await json<Decision[]>('decisions.json')
    await addSlides(h.root, '03 Lean startup.pdf', SLIDES['03 Lean startup.pdf']!)
    const again = await run({ type: 'build', course: 'course', goal: 'top' })
    expect(again.at(-1)).toMatchObject({
      type: 'built',
      lectures: [{ number: 3, title: 'Lean startup', concepts: 2, cards: 3 }],
      cards: 3,
      dropped: 0,
    })
    expect(h.model.requests.every((r) => /^Lecture (file: 03|03) /.test(r.context))).toBe(true)
    const after = await snapshot(join(h.root, 'course/lectures'))
    for (const [path, bytes] of before) expect(after.get(path)!.equals(bytes), path).toBe(true)
    expect([...after.keys()].filter((p) => !before.has(p)).sort()).toEqual([
      '03/cards.yaml',
      '03/lecture.json',
    ])
    expect(calls('map')[0]!.prompt).toContain(
      'use exactly that name: risk; uncertainty; effectual principles; bird in hand.',
    )
    expect((await json<CourseFile>('course.json')).lectures.map((l) => l.number)).toEqual([1, 2, 3])
    expect((await json<Decision[]>('decisions.json')).slice(0, decisionsBefore.length)).toEqual(
      decisionsBefore,
    )
    expect(await json('runs/002.json')).toMatchObject({ run: 2, lectures: [3], cards: 3, calls: 5 })

    const courseSnap = await snapshot(join(h.root, 'course'))
    const idle = await run({ type: 'build', course: 'course' })
    expect(idle.at(-1)).toEqual({
      type: 'built',
      lectures: [],
      cards: 0,
      dropped: 0,
      costUsd: 0,
      durationMs: 0,
    })
    expect(h.model.requests).toEqual([])
    expect(h.decider.requests).toEqual([])
    expect(await snapshot(join(h.root, 'course'))).toEqual(courseSnap)
  })
})

describe('slides with little text', () => {
  it('go to the decision model as pictures only with the facts that come from them', async () => {
    await courseOf()
    await addSlides(h.root, '01 Risk.pdf', [
      ['Entrepreneurship'],
      ['Risk', 'Probability is known'],
      SLIDES['01 Risk.pdf']![2]!,
      ['Agenda'],
      ['Insurance', 'Risk can be insured'],
    ])
    await run({ type: 'build', course: 'course', goal: 'top' })
    const slideOf = new Map<string, number>()
    for (const c of (await json<Lecture>('lectures/01/lecture.json')).topics.flatMap(
      (t) => t.concepts,
    )) {
      for (const f of c.facts) slideOf.set(f.text, f.slide)
    }
    const pictured = h.decider.requests.filter((r) => r.images.length > 0)
    expect(pictured.length).toBeGreaterThan(0)
    for (const req of pictured) {
      const slides = req.questions.map((q) =>
        slideOf.get(q.type === 'choice' ? (/: "(.+)"$/.exec(q.ask)?.[1] ?? '') : ''),
      )
      expect(slides).not.toContain(undefined)
      const shown = req.images.map((i) => i.slide)
      expect(new Set(shown).size).toBe(shown.length)
      expect(shown.sort()).toEqual([...new Set(slides)].filter((s) => shown.includes(s!)).sort())
      expect(shown).not.toContain(1)
      expect(shown).not.toContain(4)
    }
  })
})

describe('goal, presets, estimate and caps', () => {
  it('applies pass and top goals and injects CONCEPT rules', async () => {
    await courseOf('01 Risk.pdf')
    await run({ type: 'build', course: 'course', goal: 'pass' })
    expect((await json<CourseFile>('course.json')).goal).toBe('pass')
    expect((await cards('01')).map((c) => c.id)).toEqual([
      '01-risk-definition-1',
      '01-risk-reverse-1',
      '01-risk-case-1',
    ])
    expect(await json<Decision[]>('decisions.json')).toEqual(
      expect.arrayContaining([
        {
          lecture: null,
          kind: 'goal',
          text: 'Goal "pass": the facts worth most get a card, at most 0.5 per slide.',
        },
        {
          lecture: 1,
          kind: 'beyond-goal',
          text: 'No cards in 01 Risk and uncertainty for "uncertainty": the goal allows 3 cards in this build, and other facts are worth more.',
        },
      ]),
    )
    expect(calls('map')[0]!.prompt).toContain(
      '- Only what can be examined is a concept. The organisation of the course is never one',
    )
    expect(calls('fill')[0]!.prompt).toContain('- Lead with the answer: the key term comes first')

    await courseOf('01 Risk.pdf')
    await run({ type: 'build', course: 'course', goal: 'top' })
    expect((await cards('01')).map((c) => c.id)).toEqual([
      '01-risk-definition-1',
      '01-risk-reverse-1',
      '01-risk-case-1',
      '01-uncertainty-definition-1',
      '01-uncertainty-contrast-1',
    ])
    expect((await card('01', '01-risk-case-1')).fields).toMatchObject({
      Back: '<mark>risk</mark>',
      Typed: '',
    })
  })

  it('estimates without model calls, honours capUsd override and stops when cap is passed', async () => {
    await courseOf('01 Risk.pdf', '02 Effectuation.pdf')
    expect(await run({ type: 'estimate', course: 'course', goal: 'top' })).toEqual([
      {
        type: 'estimate',
        lectures: 2,
        slides: 9,
        cards: 16,
        costUsd: 0,
        costEur: 0,
        credits: 0,
        capUsd: 0.25,
        unreadable: [],
      },
    ])
    expect(h.model.requests).toEqual([])
    expect(h.decider.requests).toEqual([])
    expect(await readdir(join(h.root, 'course'))).toEqual(['slides'])

    await courseOf('01 Risk.pdf')
    const custom = await run(
      { type: 'build', course: 'course', capUsd: 0.1 },
      { costPerCall: 0.06 },
    )
    expect(custom.find((e) => e.type === 'estimate')).toMatchObject({ capUsd: 0.1 })
    expect(custom.at(-1)).toMatchObject({
      type: 'failed',
      message: 'The run was stopped at 0.12 dollars, above its cap of 0.10 dollars.',
    })

    await courseOf('01 Risk.pdf')
    const over = await run({ type: 'build', course: 'course', goal: 'top' }, { costPerCall: 0.2 })
    expect(over.at(-1)).toEqual({
      type: 'failed',
      message: 'The run was stopped at 0.40 dollars, above its cap of 0.25 dollars.',
      fix: 'The lectures finished before the stop are saved. Build again to make the rest.',
    })
    expect(h.model.requests.map((r) => r.task)).toEqual(['read', 'read', 'read', 'read', 'read'])
    expect((await readdir(join(h.root, 'course'))).sort()).toEqual(['runs', 'slides'])
    expect(await json('runs/001.json')).toMatchObject({ run: 1, failed: true, cards: 0 })
  })
})

describe('resuming after cap stop and handling store write failure', () => {
  it('keeps finished lecture 1 after cap stop and builds only lecture 2 on resume', async () => {
    await courseOf('01 Risk.pdf', '02 Effectuation.pdf')
    const stopped = await run(
      { type: 'build', course: 'course', capUsd: 0.35 },
      onlyLecture2Costs(0.2),
    )
    const lectures = await snapshot(join(h.root, 'course/lectures'))
    expect(stopped.at(-1)).toMatchObject({
      type: 'failed',
      message: 'The run was stopped at 0.40 dollars, above its cap of 0.35 dollars.',
    })
    expect([...lectures.keys()].sort()).toEqual(['01/cards.yaml', '01/lecture.json'])
    expect((await json<CourseFile>('course.json')).lectures.map((l) => l.number)).toEqual([1])
    const record = await json<Run>('runs/001.json')
    expect(record).toMatchObject({ run: 1, failed: true, lectures: [1], cards: 5 })
    expect(record.costUsd).toBeGreaterThan(0.35)

    const again = await run({ type: 'build', course: 'course' })
    expect(again.at(-1)).toMatchObject({
      type: 'built',
      lectures: [{ number: 2, title: 'Effectuation' }],
    })
    expect(h.model.requests.length).toBeGreaterThan(0)
    expect(h.model.requests.every((r) => /^Lecture (file: 02|02) /.test(r.context))).toBe(true)
    const after = await snapshot(join(h.root, 'course/lectures'))
    for (const [path, bytes] of lectures) expect(after.get(path)!.equals(bytes), path).toBe(true)
    expect((await json<CourseFile>('course.json')).lectures.map((l) => l.number)).toEqual([1, 2])
    expect(await json('runs/002.json')).toMatchObject({ run: 2, lectures: [2] })
    const lec2 = await json<Lecture>('lectures/02/lecture.json')
    expect(lec2.topics[0]!.concepts[2]).toMatchObject({ id: 'risk', since: 1 })
    expect(lec2.dropped).toContainEqual({
      concept: 'risk',
      role: 'definition',
      front: 'Knight (1921): what is risk?',
      problems: ['asks the same question as 01-risk-definition-1'],
    })
  })

  it('stops asking on store write failure and records calls under way', async () => {
    await courseOf('01 Risk.pdf', '02 Effectuation.pdf')
    await mkdir(join(h.root, 'course/lectures/01/cards.yaml'), { recursive: true })
    const events = await run({ type: 'build', course: 'course' }, onlyLecture2Costs(0))
    expect(events.at(-1)).toMatchObject({ type: 'failed' })
    const asked = h.model.requests.length
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(h.model.requests.length).toBe(asked)
    expect(await json<Run>('runs/001.json')).toMatchObject({ failed: true, calls: asked })
  })

  it('keeps finished lecture 1 when hosted proxy refuses lecture 2 for allowance, then resumes cleanly', async () => {
    await courseOf('01 Risk.pdf', '02 Effectuation.pdf')
    const stopped = await run(
      { type: 'build', course: 'course' },
      {
        script: async (req) => {
          if (req.context.startsWith('Lecture 02') && req.task === 'fill') {
            while (!existsSync(join(h.root, 'course/course.json'))) {
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
            throw new ProviderError(
              'You have no credits left in your Lectern allowance.',
              'Ask Steffen for more pilot credits, then build again.',
              'allowance',
            )
          }
          return script(req)
        },
      },
    )
    expect(stopped.at(-1)).toEqual({
      type: 'failed',
      reason: 'allowance',
      message: 'You have no credits left in your Lectern allowance.',
      fix: 'Ask Steffen for more pilot credits, then build again.',
    })
    expect((await json<CourseFile>('course.json')).lectures.map((l) => l.number)).toEqual([1])
    expect(await json<Run>('runs/001.json')).toMatchObject({ run: 1, failed: true, lectures: [1] })

    const resumed = await run({ type: 'build', course: 'course' })
    expect(resumed.at(-1)).toMatchObject({
      type: 'built',
      lectures: [{ number: 2, title: 'Effectuation' }],
    })
    expect((await json<CourseFile>('course.json')).lectures.map((l) => l.number)).toEqual([1, 2])
  })
})

describe('commands', () => {
  it('fails on empty course or unknown command', async () => {
    await courseOf()
    expect((await run({ type: 'build', course: 'course' })).at(-1)).toEqual({
      type: 'failed',
      message: 'No PDF found in course/slides.',
      fix: 'Put one PDF per lecture into the slides folder of the course.',
    })
    expect((await run({ type: 'outline', course: 'course' }))[0]).toMatchObject({
      type: 'failed',
      message: 'Lectern did not understand this command.',
    })
  })

  it('merges near-identical scripted facts in build() before planning cards', async () => {
    await courseOf('01 Risk.pdf')
    const dupA =
      'Knight (1921) defines risk as an outcome whose probability can be calculated accurately.'
    const dupB =
      'Knight (1921) defines risk as an outcome whose probability can be calculated accurately today.'
    const events = await run(
      { type: 'build', course: 'course', goal: 'top' },
      {
        script: (req) => {
          if (req.task === 'read' && req.prompt.startsWith('Read slide 2'))
            return { facts: [{ concept: 'Risk', text: dupA, items: 0 }] }
          if (req.task === 'read' && req.prompt.startsWith('Read slide 3'))
            return { facts: [{ concept: 'Risk', text: dupB, items: 0 }] }
          if (req.task === 'read') return { facts: [] }
          if (req.task === 'map') {
            return {
              title: 'Risk and uncertainty',
              topics: [{ name: 'Basics', concepts: [{ name: 'Risk', facts: ['F1', 'F2'] }] }],
              repeats: [],
            }
          }
          if (req.task === 'fill') {
            return {
              cards: [
                {
                  card: '1',
                  cardType: 'definition',
                  question: 'Knight (1921): what is risk?',
                  answer: 'An outcome whose ==probability can be calculated== accurately.',
                  extra: '',
                },
              ],
            }
          }
          return { unused: true }
        },
      },
    )
    expect(events.at(-1)).toMatchObject({
      type: 'built',
      lectures: [{ number: 1, concepts: 1, cards: 1 }],
      cards: 1,
    })
    expect(calls('fill')).toHaveLength(1)
    expect(await cards('01')).toHaveLength(1)
    const lec = await json<Lecture>('lectures/01/lecture.json')
    expect(lec.topics[0]!.concepts[0]!.facts.map((f) => f.text)).toEqual([dupB])
  })
})
