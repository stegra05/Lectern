import { beforeAll, describe, expect, it } from 'vitest'
import type { Event, Lecture } from '../src/api.ts'
import { ORGANISATION_THRESHOLD } from '../src/decide.ts'
import { decisions } from './fixtures.ts'
import { pipeline } from './harness.ts'

const h = pipeline()
const { courseOf, run, json, cards, card, calls, about } = h

describe('card checks and organisation gate', () => {
  let events: Event[]
  beforeAll(async () => {
    await courseOf('04 Pivot.pdf')
    events = await run({ type: 'build', course: 'course' })
  })

  it('asks about each card in isolation and drops organisation cards without repair', async () => {
    const asked = h.decider.requests.filter((r) => r.context.startsWith('A flashcard written'))
    expect(asked.every((r) => r.questions.length === 1 && r.images.length === 0)).toBe(true)
    expect(asked[0]!.context).toBe(
      'A flashcard written from the slides of a university course.\nQuestion: When does the exam take place?\nAnswer: On 11 February.',
    )
    expect(calls('repair').filter(about('The exam takes place on 11 February.'))).toHaveLength(0)
    expect((await json<Lecture>('lectures/04/lecture.json')).dropped).toContainEqual({
      concept: 'exam',
      role: 'definition',
      front: 'When does the exam take place?',
      problems: ['is about the organisation of the course, not its subject'],
    })
  })

  it('repairs slide-leaning questions and drops circular answers after two repairs', async () => {
    const repair = calls('repair').find(
      about('A pivot changes the strategy and keeps the vision.'),
    )!
    expect(repair.prompt).toContain(
      '- the question refers to the slides or the session; ask about the subject itself',
    )
    expect((await card('04', '04-pivot-definition-1')).fields.Front).toBe(
      'Lean startup: what does a pivot change?',
    )
    expect(
      calls('repair').filter(about('A venture perseveres when its numbers improve.')),
    ).toHaveLength(2)
    expect((await json<Lecture>('lectures/04/lecture.json')).dropped).toContainEqual({
      concept: 'persevere',
      role: 'definition',
      front: 'When does a venture persevere?',
      problems: ['the answer only repeats the question; say what the slide adds'],
    })
    expect(events.at(-1)).toMatchObject({ cards: 1, dropped: 2 })
  })

  it.each([
    ['keeps under threshold', ORGANISATION_THRESHOLD - 0.01, true],
    ['drops over threshold', ORGANISATION_THRESHOLD + 0.01, false],
  ])('%s', async (_, p, kept) => {
    await courseOf('04 Pivot.pdf')
    const scoring: typeof decisions = (q, req) =>
      q.type === 'predicate'
        ? {
            type: 'predicate',
            probability: req.context.includes('When does the exam take place?') ? p : 0.02,
          }
        : decisions(q, req)
    await run({ type: 'build', course: 'course' }, { decide: scoring })
    const examCard = (await cards('04')).find((c) => c.id === '04-exam-definition-1')
    expect(Boolean(examCard)).toBe(kept)
  })
})
