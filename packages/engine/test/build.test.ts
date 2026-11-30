import { describe, expect, it } from 'vitest'
import { readCards, readJson } from '../src/course.ts'
import type { CourseFile } from '../src/course.ts'
import { makePdf, runCourse, scriptedModel } from './harness.ts'

const SLIDES = {
  '01_Intro.pdf': [
    ['Entrepreneurship'],
    ['Effectuation', 'Start with your available means.', 'Limit downside risk to affordable loss.'],
  ],
  '02_Growth.pdf': [['Growth'], ['Greiner Model', 'Evolution alternates with revolution.']],
}

describe('build pipeline', () => {
  it('builds incremental lectures and leaves earlier lectures untouched', async () => {
    const { store, engine, events } = await runCourse('econ', SLIDES)
    const built = events.find((e) => e.type === 'built')
    expect(built?.type).toBe('built')
    if (built?.type === 'built') expect(built.lectures).toHaveLength(2)

    const courseFile = await readJson<CourseFile>(store, 'econ/course.json')
    expect(courseFile?.lectures).toHaveLength(2)
    const beforeCards = await store.read('econ/lectures/01/cards.yaml')

    await engine.run(
      {
        type: 'add',
        course: 'econ',
        files: [
          {
            name: '03_Exit.pdf',
            data: await makePdf([['Exit'], ['IPO', 'Public listing of shares.']]),
          },
        ],
      },
      () => {},
    )
    const second: typeof events = []
    await engine.run({ type: 'build', course: 'econ' }, (e) => second.push(e))
    const built2 = second.find((e) => e.type === 'built')
    if (built2?.type === 'built') expect(built2.lectures.map((l) => l.number)).toEqual([3])
    expect(await store.read('econ/lectures/01/cards.yaml')).toBe(beforeCards)
  })

  it('drops organisation cards, repairs rejected cards, and enforces the cost cap', async () => {
    const { store, events } = await runCourse(
      'capped',
      { '01_Intro.pdf': SLIDES['01_Intro.pdf'] },
      {
        model: scriptedModel((req) => {
          if (req.task === 'read')
            return {
              facts: [
                {
                  concept: 'Grading',
                  text: 'Grading policy is 100% final exam.',
                  items: 0,
                  worth: 3,
                },
              ],
            }
          if (req.task === 'map')
            return {
              title: 'Intro',
              topics: [{ name: 'T', concepts: [{ name: 'Grading', facts: ['F1'] }] }],
              repeats: [],
            }
          const card = {
            kind: 'qa',
            front: 'What is the grading policy?',
            back: 'The grading policy is ==100% final exam==.',
            extra: '',
            code: '',
            showSlide: false,
          }
          return req.task === 'fill' ? { cards: [{ card: '1', ...card }] } : card
        }, 0.001),
      },
    )
    expect(events.some((e) => e.type === 'built')).toBe(true)
    expect(await readCards(store, 'capped', 1)).toEqual([])

    const over = await runCourse(
      'over',
      { '01_Intro.pdf': SLIDES['01_Intro.pdf'] },
      { model: scriptedModel(() => ({ facts: [] }), 1) },
    )
    expect(over.events.find((e) => e.type === 'failed')?.type).toBe('failed')
  })
})
