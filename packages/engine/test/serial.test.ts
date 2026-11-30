import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { offlineDecisions, offlineModel } from '../src/adapters/offline.ts'
import { type ShownCard } from '../src/api.ts'
import { SLIDES } from './fixtures.ts'
import { offlineEnv } from './harness.ts'
import { makePdf } from './helpers.ts'

const COURSE = 'entrepreneurship-ws26'
const at = { course: COURSE, lecture: 1 }
const env = offlineEnv()

const add = async (name: string) =>
  env.run({
    type: 'add',
    course: COURSE,
    files: [{ name, data: await makePdf(SLIDES[name]!) }],
    to: 'slides',
  })
const cards = async () => (await env.only({ type: 'cards', ...at }, 'cards')).cards
const slotsOf = async (card: string) =>
  (await env.only({ type: 'slots', ...at, card }, 'slots')).slots
const record = async () =>
  (
    JSON.parse(await readFile(join(env.root, COURSE, 'anki.json'), 'utf8')) as {
      notes: Record<string, number>
    }
  ).notes

beforeEach(async () => {
  await env.reset()
  await env.run({ type: 'create', name: 'Entrepreneurship WS26' })
  await add('01 Risk.pdf')
  expect((await env.last({ type: 'build', course: COURSE })).type).toBe('built')
})

describe('commands on one course', () => {
  it('run one after the other: two edits of one lecture at once both survive', async () => {
    const [first, second] = (await cards()).filter((c) => c.fields.Role === 'definition')
    const editTo = async (card: ShownCard, front: string) => ({
      type: 'edit',
      ...at,
      card: card.id,
      slots: { ...(await slotsOf(card.id)), front },
    })
    const answers = await Promise.all([
      env.run(await editTo(first!, 'Knight (1921): what is risk?')),
      env.run(await editTo(second!, 'Knight (1921): what is uncertainty?')),
    ])
    expect(answers.map((events) => events.map((e) => e.type))).toEqual([['edited'], ['edited']])
    const after = await cards()
    expect(after.find((c) => c.id === first!.id)!.fields.Front).toBe('Knight (1921): what is risk?')
    expect(after.find((c) => c.id === second!.id)!.fields.Front).toBe(
      'Knight (1921): what is uncertainty?',
    )
  })

  it('leave no note and no record of a card removed while the course is sent', async () => {
    const card = (await cards())[0]!
    const [sent, removed] = await Promise.all([
      env.run({ type: 'send', course: COURSE }),
      env.run({ type: 'remove', ...at, card: card.id }),
    ])
    expect(sent.at(-1)!.type).toBe('sent')
    expect(removed).toEqual([{ type: 'removed', card: card.id }])
    expect(await record()).not.toHaveProperty(card.id)
    expect(env.anki.notes.filter((n) => n.tags.some((t) => t.endsWith(`::${card.id}`)))).toEqual([])
    expect(env.anki.notes).toHaveLength(Object.keys(await record()).length)
  })

  it('refuse at once while the cards are made, and reads do not wait', async () => {
    const card = (await cards())[0]!
    await add('02 Effectuation.pdf')
    const building = env.run(
      { type: 'build', course: COURSE },
      { model: offlineModel(20), decisions: offlineDecisions(20) },
    )
    const refused = {
      type: 'failed',
      message: 'Lectern is making the cards of this course.',
      fix: 'Wait until they are made, then try again.',
    }
    expect(await env.run({ type: 'build', course: COURSE })).toEqual([refused])
    expect(
      await env.run({ type: 'edit', ...at, card: card.id, slots: await slotsOf(card.id) }),
    ).toEqual([refused])
    expect(await env.run({ type: 'send', course: COURSE })).toEqual([refused])
    expect((await cards()).map((c) => c.id)).toContain(card.id)
    expect((await building).at(-1)).toMatchObject({ type: 'built', lectures: [{ number: 2 }] })
    expect((await env.last({ type: 'send', course: COURSE })).type).toBe('sent')
  })
})
