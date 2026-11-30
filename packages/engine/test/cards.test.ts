import { describe, expect, it } from 'vitest'
import {
  blankSlots,
  cardFields,
  cardId,
  conceptId,
  questionAndAnswer,
  slideRange,
  slug,
  toCard,
  words,
} from '../src/cards/model.ts'
import { validateSlots } from '../src/cards/validate.ts'

describe('card model & text helpers', () => {
  it('computes stable concept ids for Unicode and symbol-bearing names', () => {
    expect(slug('Bird in hand')).toBe('bird-in-hand')
    expect(slug('Риск')).toBe('риск')
    expect(conceptId('C++')).not.toBe(conceptId('C#'))
    expect(conceptId('C++')).toMatch(/^c-[0-9a-f]{6}$/)
  })

  it('counts words without markup and formats slide ranges', () => {
    expect(words('A {{c1::hidden term}} and ==marked== <sub>2</sub>')).toBe(6)
    expect(slideRange([1, 2, 3, 7])).toBe('slides 1 to 3 and 7')
    expect(slideRange([4])).toBe('slide 4')
  })

  it('validates qa and cloze cards and model-only rules', () => {
    expect(validateSlots(blankSlots('qa')).map((p) => p.field)).toEqual(['front', 'back'])
    expect(
      validateSlots({
        kind: 'qa',
        front: 'Is causation better than effectuation?',
        back: 'Yes, it **always** is.',
        extra: '',
      }),
    ).toHaveLength(2)

    expect(
      validateSlots(
        {
          kind: 'qa',
          front: 'What does slide 4 say about risk?',
          back: 'Affordable loss matters most.',
          extra: '',
        },
        { model: true },
      ),
    ).toHaveLength(1)

    expect(
      validateSlots(
        {
          kind: 'qa',
          front: 'What does slide 4 show?',
          back: 'The ==growth curve==.',
          extra: '',
          showSlide: true,
        },
        { model: true },
      ),
    ).toEqual([])

    expect(
      validateSlots({
        kind: 'cloze',
        front: 'Market development targets {{c1::geographical}} or {{c2::demographic}} segments.',
        back: '',
        extra: '',
      }),
    ).toEqual([])

    expect(
      validateSlots({
        kind: 'cloze',
        front: 'Missing {{c2::order}} in gaps.',
        back: '',
        extra: '',
      }),
    ).toHaveLength(1)
  })

  it('builds stored cards and Anki HTML fields', () => {
    const card = toCard(
      {
        kind: 'qa',
        front: 'What is causation?',
        back: 'Start from a ==given goal==.',
        extra: 'Sarasvathy <sub>2001</sub>',
      },
      {
        id: cardId(2, 'causation', 'qa', 1),
        lecture: { number: 2, title: 'Effectuation' },
        concept: { id: 'causation', name: 'Causation' },
        slide: 5,
        slideLines: ['Causation starts from a given goal and selects means.'],
      },
    )
    const fields = cardFields(card)
    expect(fields.Front).toBe('What is causation?')
    expect(fields.Back).toBe('Start from a <mark>given goal</mark>.')
    expect(fields.Extra).toBe('Sarasvathy <sub>2001</sub>')
    expect(fields.Source).toBe('Lecture 2, slide 5')
    expect(questionAndAnswer(card)).toEqual({
      question: 'What is causation?',
      answer: 'Start from a given goal.',
    })
  })
})
