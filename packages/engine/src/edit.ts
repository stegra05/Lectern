import {
  blankSlots,
  cardId,
  toCard,
  withFields,
  type Card,
  type CardKind,
  type Slots,
} from './cards/model.ts'
import { FORM_LIMITS, validateSlots } from './cards/validate.ts'
import type { Emit } from './api.ts'
import {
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
  const at = cards.findIndex((card) => card.id === id)
  if (at < 0)
    throw new EngineError('This card is no longer in the lecture.', 'Open the lecture again.')
  return at
}

function conceptOf(tree: Lecture, id: string): Concept {
  const concept = tree.topics.flatMap((topic) => topic.concepts).find((c) => c.id === id)
  if (!concept)
    throw new EngineError('This concept is no longer in the lecture.', 'Open the lecture again.')
  return concept
}

function tidy(slots: Slots): Slots {
  const code = slots.code?.replace(/\s+$/, '')
  return {
    kind: slots.kind,
    front: slots.front.trim(),
    back: slots.kind === 'cloze' ? '' : slots.back.trim(),
    extra: slots.extra.trim(),
    ...(code ? { code } : {}),
    ...(slots.showSlide ? { showSlide: true } : {}),
  }
}

export async function slots(
  ports: Ports,
  command: Place & { card?: string; kind?: CardKind },
  emit: Emit,
): Promise<void> {
  if (command.card === undefined)
    return emit({ type: 'slots', slots: blankSlots(command.kind ?? 'qa'), limits: FORM_LIMITS })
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
) {
  const filled = tidy(written)
  const problems = validateSlots(filled)
  if (problems.length > 0) return problems
  const text = await pdf.readSlides(await store.readBytes(`${paths.slides(place.course)}/${file}`))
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
  if (command.slots.kind !== old.slots.kind)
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
  await updateSent(ports, command.course, card)
  cards[at] = card
  await writeCards(ports.store, command.course, command.lecture, cards)
  emit({ type: 'edited', card: withFields(card) })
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
  const { entry, tree, cards } = await open(ports, command)
  const concept = conceptOf(tree, command.concept)
  const stem = cardId(tree.number, concept.id, command.slots.kind, 0).slice(0, -1)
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
  emit({ type: 'written', card: withFields(card) })
}
