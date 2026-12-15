#!/usr/bin/env node
/** Reference-deck evaluation: export reference/run, create batches, report coverage and spread. */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parse } from 'yaml'
import { nodeStore } from '../src/adapters/node-store.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { CLOZE, htmlToText, questionAndAnswer, two } from '../src/cards/model.ts'
import {
  paths,
  readCards,
  readJson,
  type CourseFile,
  type Lecture,
  type Run,
} from '../src/course.ts'
import { slideText } from '../src/slides.ts'
import { believable, spread } from './spread.ts'

interface ReferenceNote {
  id: number
  deck: string
  question: string
  answer: string
  source: string
  asked: number | null
}

interface Label {
  id: number
  match: 'same' | 'partial' | 'none'
  card?: string | null
  cards?: string[]
  stated: 'text' | 'picture' | 'absent' | null
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { size: { type: 'string' } },
})
const [step, ...rest] = positionals

async function anki<T>(action: string, params: Record<string, unknown>): Promise<T> {
  const response = await fetch('http://127.0.0.1:8765', {
    method: 'POST',
    body: JSON.stringify({ action, version: 6, params }),
  })
  const { result, error } = (await response.json()) as { result: T; error: string | null }
  if (error) throw new Error(error)
  return result
}

async function reference(deck: string, out: string): Promise<void> {
  const cards = await anki<number[]>('findCards', { query: `deck:"${deck}"` })
  const info = await anki<{ note: number; deckName: string }[]>('cardsInfo', { cards })
  const deckOf = new Map(info.map((c) => [c.note, c.deckName]))
  const notes = await anki<
    { noteId: number; tags: string[]; fields: Record<string, { value: string }> }[]
  >('notesInfo', { notes: [...deckOf.keys()] })
  const list: ReferenceNote[] = notes.map((note) => {
    const field = (name: string) => note.fields[name]?.value ?? ''
    const text = field('Text')
    const asked = note.tags.map((tag) => /asked::(\d+)x$/.exec(tag)?.[1]).find(Boolean)
    return {
      id: note.noteId,
      deck: deckOf.get(note.noteId)!,
      question: htmlToText(text ? text.replace(CLOZE, '[...]') : field('Front')),
      answer: text
        ? [...text.matchAll(CLOZE)].map((m) => htmlToText(m[2]!)).join('; ')
        : htmlToText(field('Back')),
      source: htmlToText(field('Source')),
      asked: asked ? Number(asked) : null,
    }
  })
  list.sort((a, b) => a.deck.localeCompare(b.deck) || a.id - b.id)
  await writeFile(join(out, 'reference.json'), `${JSON.stringify(list, null, 1)}\n`)
  console.log(`${list.length} reference notes`)
}

async function referenceFiles(folder: string, out: string): Promise<void> {
  const list: ReferenceNote[] = []
  for (const name of (await readdir(folder)).filter((n) => n.endsWith('.yaml')).sort()) {
    const deck = parse(await readFile(join(folder, name), 'utf8')) as {
      title: string
      cards: { front?: string; back?: string; text?: string }[]
    }
    for (const card of deck.cards) {
      const text = card.text ?? ''
      list.push({
        id: list.length + 1,
        deck: deck.title,
        question: htmlToText(text ? text.replace(CLOZE, '[...]') : (card.front ?? '')),
        answer: text
          ? [...text.matchAll(CLOZE)].map((m) => htmlToText(m[2]!)).join('; ')
          : htmlToText(card.back ?? ''),
        source: '',
        asked: null,
      })
    }
  }
  await writeFile(join(out, 'reference.json'), `${JSON.stringify(list, null, 1)}\n`)
  console.log(`${list.length} reference notes`)
}

async function run(folder: string, out: string): Promise<void> {
  const store = nodeStore(dirname(folder))
  const course = basename(folder)
  const file = (await readJson<CourseFile>(store, paths.course(course)))!
  const cards: { id: string; role: string; slide: number; question: string; answer: string }[] = []
  const facts: unknown[] = []
  const slides: string[] = []
  for (const { number, file: pdf } of file.lectures) {
    const lecture = (await readJson<Lecture>(store, paths.lecture(course, number)))!
    for (const card of await readCards(store, course, number)) {
      cards.push({
        id: card.id,
        role: card.slots.role,
        slide: card.slide,
        ...questionAndAnswer(card),
      })
    }
    for (const concept of lecture.topics.flatMap((t) => t.concepts)) {
      concept.facts.forEach((fact, i) =>
        facts.push({ lecture: number, concept: concept.name, order: i + 1, ...fact }),
      )
    }
    const text = await slideText(pdfjsReader, await store.readBytes(`${course}/slides/${pdf}`))
    slides.push(`## Lecture ${two(number)}: ${lecture.title}`)
    text.forEach((lines, i) => slides.push(`[${two(number)}.${i + 1}] ${lines.join(' / ')}`))
  }
  await writeFile(join(out, 'cards.json'), `${JSON.stringify(cards, null, 1)}\n`)
  await writeFile(
    join(out, 'cards.txt'),
    `${cards.map((c) => `${c.id} | ${c.question} | ${c.answer}`).join('\n')}\n`,
  )
  await writeFile(join(out, 'facts.json'), `${JSON.stringify(facts, null, 1)}\n`)
  await writeFile(join(out, 'slides.txt'), `${slides.join('\n')}\n`)
  const runs: Run[] = []
  for (const name of (await store.list(paths.runs(course))).sort()) {
    runs.push((await readJson<Run>(store, `${paths.runs(course)}/${name}`))!)
  }
  const meta = {
    course,
    runs: runs.map((r) => r.run),
    models: [...new Set(runs.map((r) => r.model))],
    goal: file.goal,
    cards: cards.length,
    effort: {
      calls: runs.reduce((s, r) => s + r.calls, 0),
      decisions: runs.reduce((s, r) => s + r.decisions, 0),
      outputTokens: runs.reduce((s, r) => s + r.outputTokens, 0),
      minutes: runs.reduce((s, r) => s + r.durationMs, 0) / 60_000,
      costUsd: runs.reduce((s, r) => s + r.costUsd, 0),
    },
  }
  await writeFile(join(out, 'meta.json'), `${JSON.stringify(meta, null, 1)}\n`)
  console.log(`${cards.length} cards, ${facts.length} facts, ${file.lectures.length} lectures`)
}

async function batches(out: string, size: number): Promise<void> {
  const notes = JSON.parse(await readFile(join(out, 'reference.json'), 'utf8')) as ReferenceNote[]
  await mkdir(join(out, 'labels'), { recursive: true })
  if ((await readdir(join(out, 'labels'))).length > 0) {
    throw new Error(
      'labels/ holds judged batches, and new batches would put their labels on other notes. Use a new eval folder.',
    )
  }
  await mkdir(join(out, 'batches'), { recursive: true })
  for (let start = 0; start < notes.length; start += size) {
    const name = `${String(start / size + 1).padStart(2, '0')}.json`
    const batch = notes
      .slice(start, start + size)
      .map(({ id, question, answer, source }) => ({ id, question, answer, source }))
    await writeFile(join(out, 'batches', name), `${JSON.stringify(batch, null, 1)}\n`)
  }
  console.log(`${Math.ceil(notes.length / size)} batches of up to ${size} notes`)
}

async function readJudged(out: string) {
  const notes = JSON.parse(await readFile(join(out, 'reference.json'), 'utf8')) as ReferenceNote[]
  const labels = new Map<number, Label>()
  for (const name of await readdir(join(out, 'labels'))) {
    if (!name.endsWith('.json')) continue
    for (const label of JSON.parse(await readFile(join(out, 'labels', name), 'utf8')) as Label[])
      labels.set(label.id, label)
  }
  const known = new Set(notes.map((n) => n.id))
  const unknown = [...labels.keys()].filter((id) => !known.has(id))
  if (unknown.length > 0)
    throw new Error(`labels for notes that are not in reference.json: ${unknown.join(', ')}`)
  return { notes, labels }
}

async function report(out: string): Promise<void> {
  const { notes, labels } = await readJudged(out)
  const judged = notes.filter((n) => labels.has(n.id))
  const share = (part: number, whole: number) =>
    whole === 0 ? '-' : `${part} of ${whole} (${Math.round((100 * part) / whole)}%)`
  const count = (list: ReferenceNote[], test: (l: Label) => boolean) =>
    list.filter((n) => test(labels.get(n.id)!)).length
  console.log(`Judged: ${judged.length} of ${notes.length} reference notes`)
  for (const match of ['same', 'partial', 'none'] as const) {
    console.log(
      `  ${match}: ${share(
        count(judged, (l) => l.match === match),
        judged.length,
      )}`,
    )
  }
  const missed = judged.filter((n) => labels.get(n.id)!.match !== 'same')
  if (missed.some((n) => labels.get(n.id)!.stated !== null)) {
    console.log('Missed notes by where their fact is:')
    for (const stated of ['text', 'picture', 'absent'] as const) {
      console.log(
        `  ${stated}: ${share(
          count(missed, (l) => l.stated === stated),
          missed.length,
        )}`,
      )
    }
    const reachable = judged.filter((n) => {
      const l = labels.get(n.id)!
      return l.match === 'same' || l.stated === 'text'
    })
    console.log(`In the slide text at all: ${share(reachable.length, judged.length)}`)
    console.log(
      `  of those, the run has: ${share(
        count(reachable, (l) => l.match === 'same'),
        reachable.length,
      )}`,
    )
  }
  console.log('Same fact, by how often the exam asked:')
  const tiers: [string, (asked: number) => boolean][] = [
    ['0-1x', (n) => n <= 1],
    ['2-4x', (n) => n >= 2 && n <= 4],
    ['5-8x', (n) => n >= 5 && n <= 8],
    ['9+x', (n) => n >= 9],
  ]
  for (const [name, test] of tiers) {
    const tier = judged.filter((n) => n.asked !== null && test(n.asked))
    console.log(
      `  ${name}: ${share(
        count(tier, (l) => l.match === 'same'),
        tier.length,
      )}`,
    )
  }
  console.log('Same fact, by subdeck:')
  for (const deck of [...new Set(judged.map((n) => n.deck))]) {
    const own = judged.filter((n) => n.deck === deck)
    console.log(
      `  ${deck}: ${share(
        count(own, (l) => l.match === 'same'),
        own.length,
      )}`,
    )
  }
}

async function spreadReport(folders: string[]): Promise<void> {
  const runs = await Promise.all(folders.map(readJudged))
  const notes = runs[0]!.notes
  const ids = notes.map((n) => n.id).join()
  runs.forEach((r, i) => {
    if (r.notes.map((n) => n.id).join() !== ids)
      throw new Error(`${folders[i]} holds other reference notes than ${folders[0]}.`)
    const unjudged = notes.filter((n) => !r.labels.has(n.id)).length
    if (unjudged > 0) throw new Error(`${folders[i]} has ${unjudged} notes without a label.`)
  })
  const same = runs.map(
    ({ labels }) =>
      new Set(notes.filter((n) => labels.get(n.id)!.match === 'same').map((n) => n.id)),
  )
  const figure = (name: string, list: ReferenceNote[]) => {
    const counts = same.map((set) => list.filter((n) => set.has(n.id)).length)
    const s = spread(counts)
    const pct = (n: number) => (list.length === 0 ? 0 : Math.round((100 * n) / list.length))
    console.log(
      `  ${name} (${list.length} notes): ${counts.join(', ')}; mean ${s.mean.toFixed(1)} (${pct(s.mean)}%), sd ${s.sd.toFixed(1)}, range ${s.max - s.min}`,
    )
    return s
  }
  console.log(`Same fact over ${runs.length} runs:`)
  const total = figure('all', notes)
  figure(
    'asked 9+x',
    notes.filter((n) => n.asked !== null && n.asked >= 9),
  )
  console.log('By subdeck:')
  for (const deck of [...new Set(notes.map((n) => n.deck))])
    figure(
      deck,
      notes.filter((n) => n.deck === deck),
    )
  console.log('Notes gained and lost between runs:')
  for (let a = 0; a < runs.length; a++)
    for (let b = a + 1; b < runs.length; b++) {
      const gained = [...same[b]!].filter((id) => !same[a]!.has(id)).length
      const lost = [...same[a]!].filter((id) => !same[b]!.has(id)).length
      console.log(`  ${basename(folders[a]!)} to ${basename(folders[b]!)}: +${gained} -${lost}`)
    }
  console.log('Smallest difference in the total worth believing, at this spread:')
  for (const k of [1, 2, 3])
    console.log(
      `  ${k} run${k > 1 ? 's' : ''} per variant: ${believable(total.sd, k).toFixed(0)} notes`,
    )
}

const out = resolve(rest.at(-1) ?? '.')
await mkdir(out, { recursive: true })
if (step === 'reference' && rest.length === 2) await reference(rest[0]!, out)
else if (step === 'reference-files' && rest.length === 2)
  await referenceFiles(resolve(rest[0]!), out)
else if (step === 'run' && rest.length === 2) await run(resolve(rest[0]!), out)
else if (step === 'batches' && rest.length === 1) await batches(out, Number(values.size ?? 40))
else if (step === 'report' && rest.length === 1) await report(out)
else if (step === 'spread' && rest.length >= 2) await spreadReport(rest.map((f) => resolve(f)))
else {
  console.error(
    'Usage: refdeck reference <anki deck> <out> | reference-files <folder> <out> | run <course> <out> | batches <out> | report <out> | spread <out> <out> ...',
  )
  process.exit(2)
}
