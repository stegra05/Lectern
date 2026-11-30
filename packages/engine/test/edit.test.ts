import { describe, expect, it } from 'vitest'
import type { Event } from '../src/api.ts'
import { runCourse } from './harness.ts'

describe('card editing, writing & removal', () => {
  it('returns slots, edits, writes own cards, refuses invalid edits, and removes cards', async () => {
    const { engine, anki } = await runCourse('edit-test', {
      '01_Intro.pdf': [
        ['Intro'],
        ['Effectuation', 'Start with your available means.', 'Affordable loss limits risk.'],
      ],
    })
    const run = async (cmd: unknown) => {
      const events: Event[] = []
      await engine.run(cmd, (e) => events.push(e))
      return events
    }

    const cardsEv = (await run({ type: 'cards', course: 'edit-test', lecture: 1 })).find(
      (e) => e.type === 'cards',
    )
    expect(cardsEv?.type === 'cards' && cardsEv.cards.length).toBeGreaterThan(0)
    const card = cardsEv?.type === 'cards' ? cardsEv.cards[0]! : undefined
    expect(card).toBeDefined()

    await run({ type: 'send', course: 'edit-test' })
    expect(anki.notes).toHaveLength(cardsEv?.type === 'cards' ? cardsEv.cards.length : 0)

    const slotsEv = (
      await run({ type: 'slots', course: 'edit-test', lecture: 1, card: card!.id })
    ).find((e) => e.type === 'slots')
    expect(slotsEv?.type === 'slots' && slotsEv.slots.kind).toBe('qa')

    const refused = (
      await run({
        type: 'edit',
        course: 'edit-test',
        lecture: 1,
        card: card!.id,
        slots: { ...card!.slots, front: '' },
      })
    ).find((e) => e.type === 'refused')
    expect(refused?.type).toBe('refused')

    const edited = (
      await run({
        type: 'edit',
        course: 'edit-test',
        lecture: 1,
        card: card!.id,
        slots: { ...card!.slots, extra: 'Updated in test.' },
      })
    ).find((e) => e.type === 'edited')
    expect(edited?.type).toBe('edited')
    expect(anki.notes.some((n) => n.fields.Extra === 'Updated in test.')).toBe(true)

    const written = (
      await run({
        type: 'write',
        course: 'edit-test',
        lecture: 1,
        concept: card!.concept.id,
        slots: {
          kind: 'cloze',
          front: 'Effectuation starts with {{c1::means}}.',
          back: '',
          extra: '',
        },
      })
    ).find((e) => e.type === 'written')
    expect(written?.type === 'written' && written.card.own).toBe(true)

    const removed = (
      await run({ type: 'remove', course: 'edit-test', lecture: 1, card: card!.id })
    ).find((e) => e.type === 'removed')
    expect(removed?.type).toBe('removed')
    expect(anki.notes).toHaveLength((cardsEv?.type === 'cards' ? cardsEv.cards.length : 1) - 1)
  })
})
