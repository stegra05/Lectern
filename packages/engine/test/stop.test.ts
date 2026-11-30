import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scriptedDecisions, scriptedModel } from '../src/adapters/fake.ts'
import { nodeStore } from '../src/adapters/node-store.ts'
import { type CourseFile, type Run } from '../src/api.ts'
import { decisions, SLIDES } from './fixtures.ts'
import { offlineEnv, onlyLecture2Costs } from './harness.ts'
import { addSlides, makePdf } from './helpers.ts'

const json = async <T>(root: string, path: string) =>
  JSON.parse(await readFile(join(root, path), 'utf8')) as T

describe('a build stopped from outside', () => {
  it('keeps the lectures it finished and records the calls it made', async () => {
    const env = offlineEnv()
    const { root } = await env.reset('')
    for (const file of ['01 Risk.pdf', '02 Effectuation.pdf'])
      await addSlides(root, file, SLIDES[file]!)
    const stop = new AbortController()
    const store = nodeStore(root)
    const model = scriptedModel(onlyLecture2Costs(0).script!)
    const events = await env.run(
      { type: 'build', course: 'course' },
      {
        store: {
          ...store,
          write: async (path, text) => {
            await store.write(path, text)
            if (path === 'course/course.json' && (JSON.parse(text) as CourseFile).lectures.length)
              stop.abort()
          },
        },
        model,
        decisions: scriptedDecisions(decisions),
      },
      stop.signal,
    )
    expect(events.at(-1)).toEqual({
      type: 'failed',
      message: 'The build was stopped.',
      fix: 'The lectures finished before the stop are saved. Build again to make the rest.',
    })
    expect(
      (await json<CourseFile>(root, 'course/course.json')).lectures.map((l) => l.number),
    ).toEqual([1])
    expect(await json<Run>(root, 'course/runs/001.json')).toMatchObject({
      failed: true,
      lectures: [1],
      calls: model.requests.length,
    })
  })
})

describe('a send stopped from outside', () => {
  it('leaves anki.json holding exactly the notes that reached Anki', async () => {
    const env = offlineEnv()
    const { root } = await env.reset()
    const course = 'entrepreneurship-ws26'
    await env.run({ type: 'create', name: 'Entrepreneurship WS26' })
    await env.run({
      type: 'add',
      course,
      files: [{ name: '01 Risk.pdf', data: await makePdf(SLIDES['01 Risk.pdf']!) }],
      to: 'slides',
    })
    expect((await env.last({ type: 'build', course })).type).toBe('built')

    const stop = new AbortController()
    const stopped = await env.run({ type: 'send', course }, {}, stop.signal, (e) => {
      if (e.type === 'sending') stop.abort()
    })
    expect(stopped.at(-1)).toEqual({
      type: 'failed',
      message: 'The send was stopped.',
      fix: 'The cards already sent stay in Anki. Send again to add the rest.',
    })
    const total = stopped.find((e) => e.type === 'sending')!.total
    const record = await json<{ notes: Record<string, number> }>(root, `${course}/anki.json`)
    const recorded = Object.values(record.notes).sort()
    expect(recorded).toEqual(env.anki.notes.map((n) => n.id).sort())
    expect(recorded.length).toBeGreaterThan(0)
    expect(recorded.length).toBeLessThan(total)

    expect(await env.last({ type: 'send', course })).toMatchObject({
      type: 'sent',
      cards: total - recorded.length,
    })
    expect(env.anki.notes).toHaveLength(total)
  })
})
