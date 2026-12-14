#!/usr/bin/env node
/** End-to-end delivery verification against a real headless AnkiConnect instance. */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { ankiConnect } from '../src/adapters/ankiconnect.ts'
import { nodeStore } from '../src/adapters/node-store.ts'
import { nodeTemplates } from '../src/adapters/node-templates.ts'
import { offlineDecisions, offlineModel } from '../src/adapters/offline.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { createEngine } from '../src/api.ts'
import type { Event } from '../src/commands.ts'
import { NOTE_TYPE_NAMES } from '../src/deliver.ts'

const [rawAnkiUrl, rawWorkDir] = process.argv.slice(2)
if (!rawAnkiUrl || !rawWorkDir) {
  console.error('Usage: node packages/engine/eval/anki-smoke.ts <ankiconnect url> <work dir>')
  process.exit(2)
}
const ankiUrl: string = rawAnkiUrl
const workDir: string = rawWorkDir

async function makePdf(slides: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const lines of slides) {
    const page = doc.addPage([720, 405])
    lines.forEach((line, i) => page.drawText(line, { x: 40, y: 350 - i * 30, size: 18, font }))
  }
  return doc.save()
}

async function ac<T>(action: string, params?: Record<string, unknown>): Promise<T> {
  const res = await fetch(ankiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, version: 6, ...(params ? { params } : {}) }),
  })
  if (!res.ok) throw new Error(`AnkiConnect ${action} HTTP ${res.status}`)
  const reply = (await res.json()) as { result: T; error: string | null }
  if (reply.error !== null) throw new Error(`AnkiConnect ${action} failed: ${reply.error}`)
  return reply.result
}

const OWNED_STYLE = /^\/\* lectern-notetype v\d+ skin:/
const COURSE_NAME = 'Scratch Smoke'
const COURSE_SLUG = 'scratch-smoke'

const engine = createEngine({
  store: nodeStore(workDir),
  pdf: pdfjsReader,
  model: offlineModel(),
  decisions: offlineDecisions(),
  anki: ankiConnect(ankiUrl),
  templates: nodeTemplates(join(import.meta.dirname, '../anki')),
  now: Date.now,
})

async function exec(command: unknown): Promise<Event[]> {
  const events: Event[] = []
  await engine.run(command, (e) => events.push(e))
  return events
}

const lec1Pdf = await makePdf([
  ['Entrepreneurship', 'Lecture 1: Risk and uncertainty'],
  [
    'Risk (Knight 1921)',
    'An outcome whose probability can be calculated or known',
    'Example: opening a hairdresser shop',
  ],
  [
    'Uncertainty (Knight 1921)',
    'An outcome whose probability cannot be calculated',
    'Example: a radically new product on a new market',
  ],
])

const lec2Pdf = await makePdf([
  ['Effectuation', 'Lecture 2'],
  [
    'Effectual principles (Sarasvathy)',
    'Bird in hand starts from your means',
    'Affordable loss caps downside before acting',
  ],
])

await exec({ type: 'create', name: COURSE_NAME })
await exec({
  type: 'add',
  course: COURSE_SLUG,
  files: [{ name: '01 Risk.pdf', data: lec1Pdf }],
  to: 'slides',
})

const build1 = await exec({ type: 'build', course: COURSE_SLUG })
assert.equal(build1.at(-1)?.type, 'built', 'Lecture 1 build did not succeed')

const preSendCards = (await exec({ type: 'cards', course: COURSE_SLUG, lecture: 1 })).find(
  (e) => e.type === 'cards',
)
assert(
  preSendCards && preSendCards.type === 'cards' && preSendCards.cards.length > 0,
  'Expected built cards for Lecture 1',
)
const writeEvents = await exec({
  type: 'write',
  course: COURSE_SLUG,
  lecture: 1,
  concept: preSendCards.cards[0]!.concept.id,
  slots: {
    role: 'cloze',
    front: 'Risk is an outcome whose probability can be calculated.',
    answers: [],
    labels: [],
    hidden: ['probability'],
    at: [0],
    extra: '',
    code: '',
  },
})
assert.equal(writeEvents.at(-1)?.type, 'written', 'Writing own cloze card failed')

const send1 = await exec({ type: 'send', course: COURSE_SLUG })
assert.equal(send1.at(-1)?.type, 'sent', 'Lecture 1 send did not succeed')

const models = await ac<string[]>('modelNames')
assert(models.includes(NOTE_TYPE_NAMES.qa), `Missing note type ${NOTE_TYPE_NAMES.qa}`)
assert(models.includes(NOTE_TYPE_NAMES.cloze), `Missing note type ${NOTE_TYPE_NAMES.cloze}`)

for (const name of [NOTE_TYPE_NAMES.qa, NOTE_TYPE_NAMES.cloze]) {
  const styling = await ac<{ css: string }>('modelStyling', { modelName: name })
  assert(OWNED_STYLE.test(styling.css), `Unexpected styling header on ${name}`)
  const tmpl = await ac<Record<string, { Front: string; Back: string }>>('modelTemplates', {
    modelName: name,
  })
  const first = Object.values(tmpl)[0]
  assert(
    first && first.Front.trim().length > 0 && first.Back.trim().length > 0,
    `Empty template on ${name}`,
  )
}

const decks1 = await ac<string[]>('deckNames')
assert(
  decks1.some((d) => d.startsWith(`${COURSE_NAME}::01 `)),
  `Missing subdeck for Lecture 1 in: ${decks1.join(', ')}`,
)

const lec1Ids = await ac<number[]>('findNotes', { query: `tag:lectern-id::${COURSE_SLUG}::*` })
assert(lec1Ids.length >= 2, 'Expected at least 2 sent notes (Q&A + Cloze) after Lecture 1')

type NoteInfo = {
  noteId: number
  modelName: string
  tags: string[]
  fields: Record<string, { value: string }>
}

const lec1Info = await ac<NoteInfo[]>('notesInfo', { notes: lec1Ids })
let qaNotes = 0
let clozeNotes = 0
for (const note of lec1Info) {
  const promptField = note.fields.Front?.value ?? note.fields.Text?.value ?? ''
  assert(promptField.trim().length > 0, `Empty prompt field on note ${note.noteId}`)
  assert(
    note.fields.Slide?.value.includes(`lectern-${COURSE_SLUG}-l01-`),
    `Missing Slide media tag on note ${note.noteId}`,
  )
  if (note.modelName === NOTE_TYPE_NAMES.qa) {
    qaNotes++
    assert(
      note.fields.Back?.value.includes('<mark>'),
      `Expected <mark> in Back slot HTML on ${note.noteId}`,
    )
  } else if (note.modelName === NOTE_TYPE_NAMES.cloze) {
    clozeNotes++
    assert(
      note.fields.Text?.value.includes('{{c1::probability}}'),
      `Expected {{c1::probability}} in Cloze Text on ${note.noteId}`,
    )
  }
}
assert(
  qaNotes > 0 && clozeNotes > 0,
  `Expected both Q&A and Cloze notes, got qa=${qaNotes} cloze=${clozeNotes}`,
)

const media = await ac<string[]>('getMediaFilesNames', {
  pattern: `lectern-${COURSE_SLUG}-*`,
})
assert(media.length > 0, 'Expected slide PNG media stored in Anki media folder')

await exec({
  type: 'add',
  course: COURSE_SLUG,
  files: [{ name: '02 Effectuation.pdf', data: lec2Pdf }],
  to: 'slides',
})

const build2 = await exec({ type: 'build', course: COURSE_SLUG })
assert.equal(build2.at(-1)?.type, 'built', 'Lecture 2 build did not succeed')

const send2 = await exec({ type: 'send', course: COURSE_SLUG })
assert.equal(send2.at(-1)?.type, 'sent', 'Lecture 2 send did not succeed')

const decks2 = await ac<string[]>('deckNames')
assert(
  decks2.some((d) => d.startsWith(`${COURSE_NAME}::02 `)),
  `Missing subdeck for Lecture 2 in: ${decks2.join(', ')}`,
)

const allIdsAfter2 = await ac<number[]>('findNotes', {
  query: `tag:lectern-id::${COURSE_SLUG}::*`,
})
assert(
  allIdsAfter2.length > lec1Ids.length,
  `Expected Lecture 2 to add notes (${allIdsAfter2.length} <= ${lec1Ids.length})`,
)
for (const id of lec1Ids) {
  assert(allIdsAfter2.includes(id), `Lecture 1 note ${id} disappeared after incremental send`)
}
const lec1InfoAfter2 = await ac<NoteInfo[]>('notesInfo', { notes: lec1Ids })
assert.deepEqual(
  lec1InfoAfter2.map((n) => n.fields),
  lec1Info.map((n) => n.fields),
  'Lecture 1 note fields changed during Lecture 2 incremental send',
)

const redundantSend = await exec({ type: 'send', course: COURSE_SLUG })
assert.deepEqual(redundantSend.at(-1), {
  type: 'failed',
  message: 'Every card of this course is already in Anki.',
  fix: 'Add a lecture and make its cards, then send again.',
})

const cardsEvent1 = await exec({ type: 'cards', course: COURSE_SLUG, lecture: 1 })
const cardsPayload = cardsEvent1.find((e) => e.type === 'cards')
assert(cardsPayload && cardsPayload.type === 'cards' && cardsPayload.cards.length > 0)
const targetCard = cardsPayload.cards.find((c) => c.slots.role !== 'cloze')!
const editedFront = 'Scratch smoke edited front question?'
const editEvents = await exec({
  type: 'edit',
  course: COURSE_SLUG,
  lecture: 1,
  card: targetCard.id,
  slots: { ...targetCard.slots, front: editedFront },
})
assert.equal(editEvents.at(-1)?.type, 'edited', 'In-place edit failed')

const allIdsAfterEdit = await ac<number[]>('findNotes', {
  query: `tag:lectern-id::${COURSE_SLUG}::*`,
})
assert.equal(
  allIdsAfterEdit.length,
  allIdsAfter2.length,
  'In-place edit changed total note count in Anki',
)

const editedInfo = await ac<NoteInfo[]>('notesInfo', {
  notes: allIdsAfterEdit,
})
const hasEditedFront = editedInfo.some((n) => {
  const val = n.fields.Front?.value ?? n.fields.Text?.value ?? ''
  return val.includes(editedFront)
})
assert(hasEditedFront, 'Expected edited front text to appear in Anki note in place')

console.log(
  JSON.stringify({
    ok: true,
    noteTypes: [NOTE_TYPE_NAMES.qa, NOTE_TYPE_NAMES.cloze],
    lec1QaNotes: qaNotes,
    lec1ClozeNotes: clozeNotes,
    lec1Notes: lec1Ids.length,
    totalNotesAfterLec2: allIdsAfter2.length,
    mediaFiles: media.length,
    inPlaceEditVerified: true,
  }),
)
