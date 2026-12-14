import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { nodeStore } from '../src/adapters/node-store.ts'
import { offlineDecisions, offlineModel } from '../src/adapters/offline.ts'
import { SLIDES } from './fixtures.ts'
import { offlineEnv } from './harness.ts'
import { makePdf, snapshot } from './helpers.ts'

const COURSE = 'entrepreneurship'
const env = offlineEnv()
let top: string

const add = async (name: string) =>
  env.run({
    type: 'add',
    course: COURSE,
    files: [{ name, data: await makePdf(SLIDES[name]!) }],
    to: 'slides',
  })
const courseFile = async () =>
  JSON.parse(await readFile(join(env.root, COURSE, 'course.json'), 'utf8')) as {
    name: string
    goal: string
  }

beforeEach(async () => {
  top = (await env.reset()).top
  await env.run({ type: 'create', name: 'Entrepreneurship', goal: 'pass' })
  await env.run({ type: 'create', name: 'Statistics' })
  await add('01 Risk.pdf')
  expect((await env.last({ type: 'build', course: COURSE })).type).toBe('built')
  expect((await env.last({ type: 'send', course: COURSE })).type).toBe('sent')
})

describe('changing the goal of a course', () => {
  it('keeps every card made, and the next lecture is built for the new goal', async () => {
    const lecture = join(env.root, COURSE, 'lectures')
    const before = await snapshot(lecture)

    expect(await env.run({ type: 'goal', course: COURSE, goal: 'top' })).toEqual([
      { type: 'goal', course: COURSE, goal: 'top' },
    ])
    expect((await courseFile()).goal).toBe('top')
    expect(await snapshot(lecture)).toEqual(before)

    await add('02 Effectuation.pdf')
    expect((await env.last({ type: 'build', course: COURSE })).type).toBe('built')
    const runs = await readdir(join(env.root, COURSE, 'runs'))
    const last = JSON.parse(
      await readFile(join(env.root, COURSE, 'runs', runs.sort().at(-1)!), 'utf8'),
    ) as unknown
    expect(last).toMatchObject({ goal: 'top', lectures: [2] })
    const after = await snapshot(lecture)
    for (const [path, bytes] of before) expect(after.get(path)).toEqual(bytes)
  })

  it('refuses a goal that is not one of the three, and a course that is not there', async () => {
    expect((await env.run({ type: 'goal', course: COURSE, goal: 'perfect' }))[0]!.type).toBe(
      'failed',
    )
    expect(await env.run({ type: 'goal', course: 'nowhere', goal: 'top' })).toEqual([
      { type: 'failed', message: 'No course found in nowhere.', fix: 'Create the course first.' },
    ])
    expect((await courseFile()).goal).toBe('pass')
  })
})

describe('renaming a course', () => {
  it('updates course.json, keeps the folder id, and leaves the sent Anki deck unchanged', async () => {
    const ankiBefore = JSON.parse(await readFile(join(env.root, COURSE, 'anki.json'), 'utf8')) as {
      deck: string
    }
    expect(await env.run({ type: 'rename', course: COURSE, name: '  Startup Basics  ' })).toEqual([
      { type: 'renamed', course: COURSE, name: 'Startup Basics' },
    ])
    expect((await courseFile()).name).toBe('Startup Basics')
    expect((await env.run({ type: 'courses' }))[0]).toMatchObject({
      courses: [
        { id: COURSE, name: 'Startup Basics' },
        { id: 'statistics', name: 'Statistics' },
      ],
    })

    await add('02 Effectuation.pdf')
    expect((await env.last({ type: 'build', course: COURSE })).type).toBe('built')
    expect((await env.last({ type: 'send', course: COURSE })).type).toBe('sent')
    const ankiAfter = JSON.parse(await readFile(join(env.root, COURSE, 'anki.json'), 'utf8')) as {
      deck: string
    }
    expect(ankiAfter.deck).toBe(ankiBefore.deck)
    expect(env.anki.notes.every((n) => n.deck.startsWith(`${ankiBefore.deck}::`))).toBe(true)
  })

  it('refuses a blank name, a missing course, and a rename during a build', async () => {
    expect((await env.run({ type: 'rename', course: COURSE, name: '   ' }))[0]!.type).toBe('failed')
    expect(await env.run({ type: 'rename', course: 'nowhere', name: 'Other' })).toEqual([
      { type: 'failed', message: 'No course found in nowhere.', fix: 'Create the course first.' },
    ])
    expect((await courseFile()).name).toBe('Entrepreneurship')

    await add('02 Effectuation.pdf')
    const building = env.run(
      { type: 'build', course: COURSE },
      { model: offlineModel(20), decisions: offlineDecisions(20) },
    )
    expect(await env.run({ type: 'rename', course: COURSE, name: 'Blocked' })).toEqual([
      {
        type: 'failed',
        message: 'Lectern is making the cards of this course.',
        fix: 'Wait until they are made, then try again.',
      },
    ])
    expect((await building).at(-1)!.type).toBe('built')
    expect((await courseFile()).name).toBe('Entrepreneurship')
  })
})

describe('deleting a course', () => {
  it('removes its folder from the library and leaves Anki and the other courses alone', async () => {
    const notes = structuredClone(env.anki.notes)
    expect(notes.length).toBeGreaterThan(0)
    expect(await env.run({ type: 'delete', course: COURSE })).toEqual([
      { type: 'deleted', course: COURSE },
    ])
    expect(await readdir(env.root)).toEqual(['statistics'])
    expect(env.anki.notes).toEqual(notes)
    expect((await env.run({ type: 'courses' }))[0]).toMatchObject({
      courses: [{ id: 'statistics' }],
    })
    expect(await env.run({ type: 'delete', course: COURSE })).toEqual([
      {
        type: 'failed',
        message: `No course found in ${COURSE}.`,
        fix: 'Delete a course from the list.',
      },
    ])
  })

  it('deletes a course whose course file is damaged, since the list still shows it', async () => {
    await writeFile(join(env.root, 'statistics', 'course.json'), '{"format": 1, "na')
    expect(await env.run({ type: 'delete', course: 'statistics' })).toEqual([
      { type: 'deleted', course: 'statistics' },
    ])
    expect(await readdir(env.root)).toEqual([COURSE])
  })

  it('refuses a name that would reach outside the course, and deletes nothing', async () => {
    await mkdir(join(top, 'outside'), { recursive: true })
    await writeFile(join(top, 'outside', 'course.json'), '{}')
    for (const course of ['', '.', '..', '../outside', `${COURSE}/slides`, `${COURSE}\\slides`]) {
      expect((await env.run({ type: 'delete', course }))[0], course).toMatchObject({
        type: 'failed',
      })
    }
    expect(await readdir(top)).toContain('outside')
    expect((await readdir(env.root)).sort()).toEqual([COURSE, 'statistics'])
    expect(await readdir(join(env.root, COURSE, 'slides'))).toEqual(['01 Risk.pdf'])
  })

  it('is refused while the cards of the course are made', async () => {
    await add('02 Effectuation.pdf')
    const building = env.run(
      { type: 'build', course: COURSE },
      { model: offlineModel(20), decisions: offlineDecisions(20) },
    )
    expect(await env.run({ type: 'delete', course: COURSE })).toEqual([
      {
        type: 'failed',
        message: 'Lectern is making the cards of this course.',
        fix: 'Wait until they are made, then try again.',
      },
    ])
    expect(await env.run({ type: 'goal', course: COURSE, goal: 'top' })).toMatchObject([
      { type: 'failed' },
    ])
    expect((await building).at(-1)!.type).toBe('built')
    expect(await readdir(env.root)).toContain(COURSE)
  })

  it('never deletes the library itself', async () => {
    await expect(nodeStore(env.root).remove('')).rejects.toThrow('cannot be deleted')
    await expect(nodeStore(env.root).remove('..')).rejects.toThrow('outside the course library')
    expect((await readdir(env.root)).sort()).toEqual([COURSE, 'statistics'])
  })
})
