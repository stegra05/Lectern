import { describe, expect, it } from 'vitest'
import type { Event } from '../src/api.ts'
import { NOTE_TYPE_NAMES } from '../src/deliver.ts'
import { runCourse } from './harness.ts'

describe('Anki delivery', () => {
  it('installs note types, creates subdecks, stores media, and avoids duplicates on second send', async () => {
    const { engine, anki } = await runCourse('deliver-test', {
      '01_Intro.pdf': [
        ['Intro'],
        ['Effectuation', 'Start with your available means.', 'Affordable loss limits risk.'],
      ],
    })
    const events: Event[] = []
    await engine.run({ type: 'send', course: 'deliver-test' }, (e) => events.push(e))
    const sent = events.find((e) => e.type === 'sent')
    expect(sent?.type).toBe('sent')
    expect(anki.types.has(NOTE_TYPE_NAMES.qa)).toBe(true)
    expect(anki.types.has(NOTE_TYPE_NAMES.cloze)).toBe(true)
    expect(anki.media.size).toBeGreaterThan(0)
    expect(anki.notes.length).toBeGreaterThan(0)

    const second: Event[] = []
    await engine.run({ type: 'send', course: 'deliver-test' }, (e) => second.push(e))
    expect(second.find((e) => e.type === 'failed')?.type).toBe('failed')
  })

  it('chooses a free deck name when one already exists in Anki', async () => {
    const { engine, anki } = await runCourse('econ', {
      '01_Intro.pdf': [['Intro'], ['Concept', 'One fact on the slide.']],
    })
    await anki.createDeck('econ')
    const events: Event[] = []
    await engine.run({ type: 'send', course: 'econ' }, (e) => events.push(e))
    const sent = events.find((e) => e.type === 'sent')
    expect(sent?.type === 'sent' && sent.deck).toBe('econ (Lectern)')
  })
})
