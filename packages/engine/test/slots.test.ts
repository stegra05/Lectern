import { describe, expect, it } from 'vitest'
import { cardFields, toCard } from '../src/cards/model.ts'
import { checkSlots, fromDraft, tidy, toDraft, type Slots } from '../src/cards/slots.ts'

const place = { concept: 'x', slide: 1 }
const written = (text: string): Slots =>
  fromDraft({ ...place, role: 'cloze', front: text, answers: [], labels: [], extra: '', code: '' })
const drafted = (slots: Slots) => toDraft(tidy(slots), place)
const gap = (front: string, hidden: string[], at: number[] = []): Slots => ({
  role: 'cloze',
  front,
  answers: [],
  labels: [],
  hidden,
  at,
  extra: '',
  code: '',
})

describe('the gaps of a cloze card', () => {
  it('stay in place on edit and when changing another gap', () => {
    const text = 'Anchoring bias makes the {{c1::bias}} of a first number stick'
    const slots = written(text)
    expect(slots.front).toBe('Anchoring bias makes the bias of a first number stick')
    expect(checkSlots(slots)).toEqual([])
    expect(drafted(slots).front).toBe(text)

    const two = '{{c1::the}} sky is blue and the grass is {{c2::green}} and the sea too'
    expect(drafted({ ...written(two), hidden: ['the', 'green'] }).front).toBe(two)
  })

  it('match whole words only, refuse ambiguous repeats, and search after previous gap', () => {
    const whole = gap('Another theory: the sky is blue', ['the'])
    expect(checkSlots(whole)).toEqual([])
    expect(drafted(whole).front).toBe('Another theory: {{c1::the}} sky is blue')

    const inside = checkSlots(gap('Another theory', ['the']))
    expect(inside.map((p) => p.field)).toEqual(['hidden'])
    expect(inside[0]!.message).toMatch(/word for word/)

    expect(checkSlots(gap('Say the sky is blue and the sea is too', ['the']))).toEqual([
      {
        field: 'hidden',
        message:
          '"the" stands more than once in the sentence. Hide a longer part, with the words next to it, so that it is clear which one.',
      },
    ])
    const longer = gap('Say the sky is blue and the sea is too', ['the sea'])
    expect(checkSlots(longer)).toEqual([])
    expect(drafted(longer).front).toBe('Say the sky is blue and {{c1::the sea}} is too')

    const sentence = 'Risk is not risk until the risk is known'
    expect(checkSlots(gap(sentence, ['risk'])).map((p) => p.field)).toEqual(['hidden'])
    const behind = gap(sentence, ['until', 'risk'])
    expect(checkSlots(behind)).toEqual([])
    expect(drafted(behind).front).toBe('Risk is not risk {{c1::until}} the {{c2::risk}} is known')
  })
})

describe('a key term', () => {
  const placement = {
    id: 'c',
    lecture: { number: 1, title: 'Risk' },
    concept: { id: 'x', name: 'x' },
    slide: 1,
    slideLines: [],
  }
  const def = (text: string, key = ''): Slots => ({
    role: 'definition',
    front: 'What does the operator do in code?',
    answers: [{ text, key }],
    labels: [],
    hidden: [],
    at: [],
    extra: '',
    code: '',
  })

  it('keeps $ literally and stays separate from == in prose', () => {
    const card = toCard(tidy(def('It costs $$5 total', '$$5')), placement)
    expect(cardFields(card).Back).toBe('It costs <mark>$$5</mark> total')
    expect(card.slots.answers[0]).toEqual({ text: 'It costs $$5 total', key: '$$5' })
    expect(drafted(def("a $& b $' c", '$&')).answers[0]).toBe("a ==$&== b $' c")

    const eq = def('a == b holds when both are equal', 'both')
    expect(checkSlots(eq)).toEqual([])
    expect(drafted(eq).answers[0]).toBe('a  b holds when ==both== are equal')
    const eqCard = toCard(tidy(eq), placement)
    expect(eqCard.slots).toEqual(eq)
    expect(cardFields(eqCard).Back).toBe('a == b holds when <mark>both</mark> are equal')
  })
})
