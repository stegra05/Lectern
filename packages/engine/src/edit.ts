/** Student card operations: inspect slots, edit, remove, and write own cards. */

import type { Emit } from './commands.ts'
import { cardId, toCard, withFields, type Card } from './cards/model.ts'
import {
  blankSlots,
  checkSlots,
  FORM_LIMITS,
  OWN_ROLES,
  tidy,
  toDraft,
  type Problem,
  type Slots,
} from './cards/slots.ts'
import { validateDraft } from './cards/validate.ts'
import {
  courseHasExams,
  paths,
  readCards,
  readJson,
  writeCards,
  type Concept,
  type CourseFile,
  type Lecture,
} from './course.ts'
import { removeSent, updateSent } from './deliver.ts'
import { EngineError } from './errors.ts'
import type { Ports } from './ports.ts'
import { slideText } from './slides.ts'

interface Place {
  course: string
  lecture: number
}

async function open({ store }: Ports, { course, lecture }: Place) {
  const file = await readJson<CourseFile>(store, paths.course(course))
  const entry = file?.lectures.find((l) => l.number === lecture)
  const tree = entry && (await readJson<Lecture>(store, paths.lecture(course, lecture)))
  if (!entry || !tree)
    throw new EngineError(
      `The course has no lecture ${lecture} with cards.`,
      'Open a lecture from the course.',
    )
  return { entry, tree, cards: await readCards(store, course, lecture) }
}

function find(cards: Card[], id: string): number {
  const at = cards.findIndex((c) => c.id === id)
  if (at < 0)
    throw new EngineError('This card is no longer in the lecture.', 'Open the lecture again.')
  return at
}

function conceptOf(tree: Lecture, id: string): Concept {
  const concept = tree.topics.flatMap((t) => t.concepts).find((c) => c.id === id)
  if (!concept)
    throw new EngineError('This concept is no longer in the lecture.', 'Open the lecture again.')
  return concept
}

export async function slots(
  ports: Ports,
  command: Place & { card?: string | undefined; role?: (typeof OWN_ROLES)[number] | undefined },
  emit: Emit,
): Promise<void> {
  if (command.card === undefined)
    return emit({
      type: 'slots',
      slots: blankSlots(command.role ?? 'definition'),
      limits: FORM_LIMITS,
    })
  const { cards } = await open(ports, command)
  const card = cards[find(cards, command.card)]!
  emit({ type: 'slots', card: card.id, slots: card.slots, limits: FORM_LIMITS })
}

async function build(
  { store, pdf }: Ports,
  place: Place,
  file: string,
  tree: Lecture,
  concept: Concept,
  card: { id: string; slide: number; own?: true },
  written: Slots,
): Promise<Card | Problem[]> {
  const problems = checkSlots(written)
  if (problems.length > 0) return problems
  const filled = tidy(written)
  const text = await slideText(pdf, await store.readBytes(`${paths.slides(place.course)}/${file}`))
  const refused = validateDraft(toDraft(filled, { concept: concept.name, slide: card.slide }), {
    slides: [...new Set([...concept.slides, card.slide])],
    slideText: (s) => text[s - 1]?.join('\n'),
    seenAsImage: () => true,
  })
  if (refused.length > 0)
    return refused.map((p) => ({
      field: 'card' as const,
      message: `${p.charAt(0).toUpperCase()}${p.slice(1)}.`,
    }))
  const built = toCard(filled, {
    id: card.id,
    lecture: { number: tree.number, title: tree.title },
    concept: { id: concept.id, name: concept.name },
    slide: card.slide,
    slideLines: text[card.slide - 1] ?? [],
  })
  if (card.own) built.own = true
  return built
}

export async function edit(
  ports: Ports,
  command: Place & { card: string; slots: Slots },
  emit: Emit,
): Promise<void> {
  const { entry, tree, cards } = await open(ports, command)
  const at = find(cards, command.card)
  const old = cards[at]!
  if (command.slots.role !== old.slots.role)
    throw new EngineError('A card keeps its kind.', 'Remove the card and write a new one.')
  const card = await build(
    ports,
    command,
    entry.file,
    tree,
    conceptOf(tree, old.concept.id),
    old,
    command.slots,
  )
  if (Array.isArray(card)) return emit({ type: 'refused', problems: card })
  if (old.exam) {
    card.exam = old.exam
    card.excerpt = old.excerpt
  }
  await updateSent(ports, command.course, card)
  cards[at] = card
  await writeCards(ports.store, command.course, command.lecture, cards)
  const hasExams = await courseHasExams(ports.store, command.course)
  emit({ type: 'edited', card: withFields(card, { hasExams }) })
}

export async function remove(
  ports: Ports,
  command: Place & { card: string },
  emit: Emit,
): Promise<void> {
  const { cards } = await open(ports, command)
  const at = find(cards, command.card)
  await removeSent(ports, command.course, command.card)
  cards.splice(at, 1)
  await writeCards(ports.store, command.course, command.lecture, cards)
  emit({ type: 'removed', card: command.card })
}

export async function write(
  ports: Ports,
  command: Place & { concept: string; slots: Slots },
  emit: Emit,
): Promise<void> {
  const { role } = command.slots
  if (!(OWN_ROLES as readonly string[]).includes(role)) {
    throw new EngineError(
      'A card of your own is a question with its answer, or a sentence with gaps.',
      'Choose one of the two kinds.',
    )
  }
  const { entry, tree, cards } = await open(ports, command)
  const concept = conceptOf(tree, command.concept)
  const stem = cardId(tree.number, concept.id, role, 0).slice(0, -1)
  const taken = cards
    .filter((c) => c.id.startsWith(stem))
    .map((c) => Number(c.id.slice(stem.length)))
    .filter(Number.isInteger)
  const id = `${stem}${Math.max(0, ...taken) + 1}`
  const card = await build(
    ports,
    command,
    entry.file,
    tree,
    concept,
    { id, slide: concept.slides[0] ?? 1, own: true },
    command.slots,
  )
  if (Array.isArray(card)) return emit({ type: 'refused', problems: card })
  await writeCards(ports.store, command.course, command.lecture, [...cards, card])
  const hasExams = await courseHasExams(ports.store, command.course)
  emit({ type: 'written', card: withFields(card, { hasExams }) })
}
