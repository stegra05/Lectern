import { describe, expect, it } from 'vitest'
import { offlineModel } from '../src/adapters/offline.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { createEngine, type Event } from '../src/api.ts'
import { makePdf, templates, tempRoot } from './harness.ts'
import { memoryAnki } from '../src/adapters/memory-anki.ts'
import { nodeStore } from '../src/adapters/node-store.ts'

describe('library & file management', () => {
  it('creates, lists, adds PDFs (skipping duplicates and junk), removes files, sets goal, renders slides, and deletes courses', async () => {
    const store = nodeStore(await tempRoot())
    const engine = createEngine({
      store,
      pdf: pdfjsReader,
      model: offlineModel(),
      anki: memoryAnki(),
      templates,
      now: Date.now,
    })
    const run = async (cmd: unknown) => {
      const events: Event[] = []
      await engine.run(cmd, (e) => events.push(e))
      return events
    }

    await run({ type: 'create', name: 'Econ' })
    await run({ type: 'create', name: 'econ' })
    const listed = (await run({ type: 'courses' })).find((e) => e.type === 'courses')
    expect(listed?.type === 'courses' && listed.courses.map((c) => c.id)).toEqual([
      'econ',
      'econ-2',
    ])

    const added = (
      await run({
        type: 'add',
        course: 'econ',
        files: [
          { name: '01_Intro.pdf', data: await makePdf([['Title'], ['Concept', 'Fact one.']]) },
          { name: '.venv/ignored.pdf', data: await makePdf([['Junk']]) },
          { name: '02_Notes.pdf', data: await makePdf([['Notes', 'More facts.']]) },
          { name: '02_Notes.pdf', data: await makePdf([['Notes', 'More facts.']]) },
        ],
      })
    ).find((e) => e.type === 'added')
    expect(added?.type === 'added' && added.added).toEqual(['01_Intro.pdf', '02_Notes.pdf'])
    expect(added?.type === 'added' && added.skipped).toBe(2)

    await run({ type: 'removeFile', course: 'econ', file: '02_Notes.pdf' })
    await run({ type: 'goal', course: 'econ', goal: 'top' })
    const slide = (await run({ type: 'slide', course: 'econ', lecture: 1, slide: 1 })).find(
      (e) => e.type === 'slide',
    )
    expect(slide?.type === 'slide' && slide.png.length).toBeGreaterThan(20)

    await run({ type: 'delete', course: 'econ' })
    const after = (await run({ type: 'courses' })).find((e) => e.type === 'courses')
    expect(after?.type === 'courses' && after.courses.map((c) => c.id)).toEqual(['econ-2'])
  })
})
