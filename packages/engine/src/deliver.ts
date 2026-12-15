/** Anki delivery: note types, incremental subdeck send, and sent-card edit/remove sync. */

import type { Emit } from './commands.ts'
import { cardFields, slug, two, type Card } from './cards/model.ts'
import { ROLE_SPECS } from './cards/roles.ts'
import { courseHasExams, paths, readCards, readJson, writeJson, type CourseFile } from './course.ts'
import { EngineError } from './errors.ts'
import type { Ports, Store } from './ports.ts'

const PROVENANCE = [
  'Lecture',
  'Topic',
  'Source',
  'Asked',
  'Part',
  'Extra',
  'Excerpt',
  'Slide',
  'Diagram',
  'Key',
]
const QA_FIELDS = ['Front', 'Back', 'Role', 'Slots', 'Code', 'Typed', ...PROVENANCE]
const CLOZE_FIELDS = ['Text', 'Role', 'Typed', ...PROVENANCE]

export const NOTE_TYPE_NAMES = { qa: 'Lectern Q&A', cloze: 'Lectern Cloze v3' } as const
const OWNED = /^\/\* lectern-notetype v\d+ skin:/
const ATTEMPTS = 3

interface Delivery {
  deck?: string
  notes: Record<string, number>
}

const readDelivery = async (store: Store, course: string): Promise<Delivery> =>
  (await readJson<Delivery>(store, paths.anki(course))) ?? { notes: {} }

export async function sentCards(store: Store, course: string): Promise<Set<string>> {
  return new Set(Object.keys((await readDelivery(store, course)).notes))
}

const deckPart = (name: string) => name.replace(/::+/g, ':').replace(/"/g, '').trim()
const tagged = (course: string) => slug(course) || 'course'
const idTag = (course: string, card: Card) => `lectern-id::${tagged(course)}::${card.id}`

function freeDeck(decks: string[], course: string): string {
  const taken = new Set(decks.map((d) => d.toLowerCase()))
  const name = deckPart(course)
  let deck = name
  for (let n = 1; taken.has(deck.toLowerCase()); n++)
    deck = n === 1 ? `${name} (Lectern)` : `${name} (Lectern ${n})`
  return deck
}

function fieldsForAnki(course: string, card: Card, hasExams = false): Record<string, string> {
  return Object.fromEntries(
    Object.entries(cardFields(card, { hasExams })).map(([name, value]) => [
      name,
      value.replace(/(<img src=")(l\d+-s\d+\.png">)/g, `$1lectern-${tagged(course)}-$2`),
    ]),
  )
}

function tags(course: string, lecture: number, card: Card): string[] {
  const name = tagged(course)
  return [
    `${name}::lecture::${two(lecture)}`,
    `${name}::role::${card.slots.role}`,
    ...(card.own ? [`${name}::own`] : []),
    idTag(course, card),
  ]
}

export async function updateSent({ store, anki }: Ports, course: string, card: Card) {
  const delivery = await readDelivery(store, course)
  const note = delivery.notes[card.id]
  if (note === undefined) return
  if ((await anki.existingNotes([note])).length > 0) {
    const hasExams = await courseHasExams(store, course)
    await anki.updateNote(note, fieldsForAnki(course, card, hasExams))
  } else {
    delete delivery.notes[card.id]
    await writeJson(store, paths.anki(course), delivery)
  }
}

export async function removeSent({ store, anki }: Ports, course: string, card: string) {
  const delivery = await readDelivery(store, course)
  const note = delivery.notes[card]
  if (note === undefined) return
  await anki.deleteNotes([note])
  delete delivery.notes[card]
  await writeJson(store, paths.anki(course), delivery)
}

export async function send(
  ports: Ports,
  { course }: { course: string },
  emit: Emit,
  signal?: AbortSignal,
): Promise<void> {
  const { store, pdf, anki, templates } = ports
  const file = await readJson<CourseFile>(store, paths.course(course))
  if (!file) throw new EngineError(`No course found in ${course}.`, 'Create the course first.')

  const delivery = await readDelivery(store, course)
  const waiting: { lecture: CourseFile['lectures'][number]; cards: Card[] }[] = []
  for (const lecture of file.lectures) {
    const cards = (await readCards(store, course, lecture.number)).filter(
      (c) => !(c.id in delivery.notes),
    )
    if (cards.length > 0) waiting.push({ lecture, cards })
  }
  const total = waiting.reduce((sum, { cards }) => sum + cards.length, 0)
  if (total === 0) {
    throw new EngineError(
      'Every card of this course is already in Anki.',
      'Add a lecture and make its cards, then send again.',
    )
  }

  const existing = new Set(await anki.noteTypes())
  const { templates: tmpl, css } = await templates.load()
  for (const type of [
    {
      name: NOTE_TYPE_NAMES.qa,
      cloze: false,
      fields: QA_FIELDS,
      css,
      template: { name: 'Card', front: tmpl.front, back: tmpl.back },
    },
    {
      name: NOTE_TYPE_NAMES.cloze,
      cloze: true,
      fields: CLOZE_FIELDS,
      css,
      template: { name: 'Cloze', front: tmpl.clozeFront, back: tmpl.clozeBack },
    },
  ]) {
    if (!existing.has(type.name)) await anki.createNoteType(type)
    else if (OWNED.test(await anki.styling(type.name))) await anki.restyle(type)
  }

  if (!delivery.deck) {
    delivery.deck = freeDeck(await anki.deckNames(), file.name)
    await writeJson(store, paths.anki(course), delivery)
  }

  type Item = { card: Card; lecture: number; deck: string }
  const lost = async (items: Item[]): Promise<Item[]> => {
    const there = new Set(
      await anki.existingNotes(items.map(({ card }) => delivery.notes[card.id]!)),
    )
    const gone = items.filter(({ card }) => !there.has(delivery.notes[card.id]!))
    for (const { card } of gone) delete delivery.notes[card.id]
    return gone
  }
  const hasExams = await courseHasExams(store, course)
  const add = async (items: Item[], onAdded?: (item: Item) => void): Promise<void> => {
    let missing = items
    for (let attempt = 1; missing.length > 0 && attempt <= ATTEMPTS; attempt++) {
      for (const item of missing) {
        if (signal?.aborted) {
          throw new EngineError(
            'The send was stopped.',
            'The cards already sent stay in Anki. Send again to add the rest.',
          )
        }
        const { card, lecture, deck } = item
        let note = (await anki.taggedNotes(idTag(course, card)))[0]
        if (note === undefined) {
          try {
            note = await anki.addNote({
              deck,
              noteType: NOTE_TYPE_NAMES[ROLE_SPECS[card.slots.role].note],
              fields: fieldsForAnki(course, card, hasExams),
              tags: tags(course, lecture, card),
            })
          } catch (error) {
            note = (await anki.taggedNotes(idTag(course, card)).catch(() => []))[0]
            if (note === undefined) throw error
          }
        }
        delivery.notes[card.id] = note
        if (attempt === 1) onAdded?.(item)
      }
      missing = await lost(missing)
    }
    if (missing.length > 0) {
      throw new EngineError(
        `${missing.length} ${missing.length === 1 ? 'card' : 'cards'} did not stay in Anki.`,
        'Do not undo or edit in Anki while Lectern sends. Then send again: only the missing cards are added.',
      )
    }
  }

  let done = 0
  const sent: Item[] = []
  try {
    for (const { lecture, cards } of waiting) {
      const deck = `${delivery.deck}::${two(lecture.number)} ${deckPart(lecture.title)}`
      await anki.createDeck(deck)
      const slides = [...new Set(cards.map((c) => c.slide))].sort((a, b) => a - b)
      for (const image of await pdf.renderSlides(
        await store.readBytes(`${paths.slides(course)}/${lecture.file}`),
        slides,
      )) {
        await anki.storeMedia(
          `lectern-${tagged(course)}-l${two(lecture.number)}-s${two(image.slide)}.png`,
          image.png,
        )
      }
      const items = cards.map((card) => ({ card, lecture: lecture.number, deck }))
      await add(items, () =>
        emit({ type: 'sending', lecture: lecture.number, done: ++done, total }),
      )
      sent.push(...items)
    }
    await add(await lost(sent))
  } finally {
    await writeJson(store, paths.anki(course), delivery)
  }
  emit({
    type: 'sent',
    deck: delivery.deck,
    cards: done,
    lectures: waiting.map(({ lecture }) => lecture.number),
  })
}
