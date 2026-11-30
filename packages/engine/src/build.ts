import { createAsk, type AskModel, type Meter } from './ask.ts'
import {
  cardFields,
  cardId,
  htmlToText,
  toCard,
  two,
  wordingKey,
  type Card,
  type CardKind,
  type Goal,
  type Slots,
} from './cards/model.ts'
import { validateSlots } from './cards/validate.ts'
import type { BuildCommand, Emit, EstimateCommand, Event } from './api.ts'
import { estimate, LOW_TEXT_CHARS } from './cost.ts'
import {
  assignNumbers,
  inCourseOrder,
  paths,
  readCards,
  readJson,
  sha256,
  titleFromFile,
  writeCards,
  writeJson,
  type Concept,
  type CourseFile,
  type Fact,
  type Lecture,
} from './course.ts'
import { cannotRead, EngineError, orUnreadable, type Unreadable } from './errors.ts'
import { askGroups, askSlide, factId, slidesBlock } from './mapper.ts'
import { plan } from './plan.ts'
import type { Ports, SlideImage } from './ports.ts'
import { fromGroups, settleMap } from './tree.ts'
import { CARDS_PER_CALL, createWriter, type CardJob, type Writer } from './writer.ts'

const REPAIRS = 2
type OpenLecture = Lecture & {
  sha256: string
  text: string[][]
  pictures: SlideImage[]
  images: SlideImage[]
  context: string
  cardContext: string
  beyondGoal: Concept[]
}
type Item = {
  id: string
  order: number
  lecture: OpenLecture
  concept: Concept
  fact: Fact
  kind: CardKind
  slots: Slots
  problems: string[]
  card?: Card
}

const each = <T, R>(items: T[], work: (item: T, index: number) => Promise<R>) =>
  Promise.all(items.map(work))
const begin = <T>(work: Promise<T>) => {
  void work.catch(() => undefined)
  return work
}

export function withoutFurniture(slides: string[][]): string[][] {
  if (slides.length < 3) return slides
  const shape = (line: string) => line.replace(/\d+/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
  const count = new Map<string, number>()
  for (const lines of slides)
    for (const s of new Set(lines.map(shape))) count.set(s, (count.get(s) ?? 0) + 1)
  const least = Math.max(3, slides.length * 0.5)
  const repeated = (line: string) => (count.get(shape(line)) ?? 0) >= least
  return slides.map((lines) =>
    lines.filter((line, i) =>
      shape(line) === ''
        ? !(repeated(line) && (i === 0 || i === lines.length - 1))
        : !repeated(line),
    ),
  )
}

async function survey(ports: Ports, command: BuildCommand | EstimateCommand) {
  const { store, pdf } = ports
  const course = command.course
  const existing = await readJson<CourseFile>(store, paths.course(course))
  const goal: Goal = command.goal ?? existing?.goal ?? 'good'
  const files = inCourseOrder(await store.list(paths.slides(course)))
  if (files.length === 0)
    throw new EngineError(
      `No PDF found in ${paths.slides(course)}.`,
      'Put one PDF per lecture into the slides folder of the course.',
    )
  const known = new Set(existing?.lectures.map((l) => l.file))
  const fresh = files.filter((f) => !known.has(f))
  const numbers = assignNumbers(existing?.lectures.map((l) => l.number) ?? [], fresh)
  const unreadable: { file: string; why: Unreadable }[] = []
  const lectures: {
    number: number
    file: string
    sha256: string
    text: string[][]
    pictures: SlideImage[]
    images: SlideImage[]
  }[] = []

  for (const [i, file] of fresh.entries()) {
    const bytes = await store.readBytes(`${paths.slides(course)}/${file}`)
    const slides = await orUnreadable(
      (async () => {
        const text = withoutFurniture(await pdf.readSlides(bytes))
        return {
          text,
          pictures: await pdf.renderSlides(
            bytes,
            text.map((_, s) => s + 1),
          ),
        }
      })(),
    )
    if (typeof slides === 'string') unreadable.push({ file, why: slides })
    else {
      lectures.push({
        number: numbers[i]!,
        file,
        sha256: await sha256(bytes),
        ...slides,
        images: slides.pictures.filter((_, s) => slides.text[s]!.join(' ').length < LOW_TEXT_CHARS),
      })
    }
  }

  const sizes = lectures.map((l) => ({
    chars: l.text.flat().join(' ').length,
    slides: l.text.length,
    images: l.images.length,
  }))
  return {
    course,
    existing,
    goal,
    lectures,
    estimate: { ...estimate(sizes, goal, { model: ports.model.price }), unreadable },
  }
}

export async function estimateCourse(
  ports: Ports,
  command: EstimateCommand,
  emit: Emit,
): Promise<void> {
  emit({ type: 'estimate', ...(await survey(ports, command)).estimate })
}

export async function build(
  ports: Ports,
  command: BuildCommand,
  emit: Emit,
  signal?: AbortSignal,
): Promise<void> {
  const { store } = ports
  const startedAt = ports.now()
  const meter: Meter = {
    calls: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  }

  emit({ type: 'phase', phase: 'read', status: 'started', total: 0 })
  const {
    course,
    existing,
    goal,
    lectures: read,
    estimate: estimated,
  } = await survey(ports, command)
  const [stuck] = estimated.unreadable
  if (read.length === 0 && stuck) throw cannotRead(stuck.file, stuck.why)
  if (read.length === 0) {
    emit({ type: 'phase', phase: 'read', status: 'done', total: 0 })
    emit({ type: 'built', lectures: [], cards: 0, dropped: 0, costUsd: 0, durationMs: 0 })
    return
  }

  const capUsd = command.capUsd ?? estimated.capUsd
  emit({ type: 'estimate', ...estimated, capUsd })
  const { model, stop } = createAsk(ports, meter, capUsd, signal)
  const ranked = (priority: number): { model: AskModel; writer: Writer } => {
    const m: AskModel = (r, s, own) => model(r, s, own ?? priority)
    return { model: m, writer: createWriter(m) }
  }
  emit({ type: 'phase', phase: 'read', status: 'done', total: read.length })

  const done = {
    lectures: [] as Extract<Event, { type: 'built' }>['lectures'][number][],
    dropped: 0,
  }

  try {
    const earlier = new Map<string, { name: string; lecture: number }>()
    const existingCards: { id: string; card: Card }[] = []
    for (const { number } of existing?.lectures ?? []) {
      const l = await readJson<Lecture>(store, paths.lecture(course, number))
      for (const c of l?.topics.flatMap((t) => t.concepts) ?? [])
        if (!earlier.has(c.id)) earlier.set(c.id, { name: c.name, lecture: number })
      for (const card of await readCards(store, course, number))
        existingCards.push({ id: card.id, card })
    }

    emit({ type: 'phase', phase: 'map', status: 'started', total: read.length })
    const foundSlides = read.map((lecture, i) =>
      begin(
        (async () => {
          const ctx = slidesBlock(`Lecture file: ${lecture.file}`, lecture.text, [])
          const first = await askSlide(ranked(-i).model, ctx, {
            number: 1,
            lines: lecture.text[0]!,
            image: lecture.pictures[0]!,
          })
          const rest = await each(lecture.text.slice(1), (lines, s) =>
            askSlide(ranked(-i).model, ctx, {
              number: s + 2,
              lines,
              image: lecture.pictures[s + 1]!,
            }),
          )
          return [first, ...rest].flat()
        })(),
      ),
    )

    const lectures: OpenLecture[] = []
    for (const [i, lecture] of read.entries()) {
      const source = {
        context: slidesBlock(`Lecture file: ${lecture.file}`, lecture.text, lecture.images),
        images: lecture.images,
      }
      const found = await foundSlides[i]!
      const grouping = await askGroups(
        ranked(1).model,
        source,
        found,
        [...earlier.values()].map((c) => c.name),
      )
      const settled = settleMap(fromGroups(found, grouping, factId), {
        slides: lecture.text.length,
        earlier,
        fallbackTitle: titleFromFile(lecture.file, lecture.number),
      })
      for (const c of settled.topics.flatMap((t) => t.concepts))
        if (!earlier.has(c.id)) earlier.set(c.id, { name: c.name, lecture: lecture.number })
      lectures.push({
        ...lecture,
        title: settled.title,
        slides: lecture.text.length,
        topics: settled.topics,
        leftOut: settled.leftOut,
        dropped: [],
        context: slidesBlock(
          `Lecture ${two(lecture.number)} ${settled.title}`,
          lecture.text,
          lecture.images,
        ),
        cardContext: slidesBlock(
          `Lecture ${two(lecture.number)} ${settled.title}`,
          lecture.text,
          [],
        ),
        beyondGoal: [],
      })
      emit({
        type: 'progress',
        phase: 'map',
        done: i + 1,
        total: read.length,
        lecture: lecture.number,
      })
    }

    const planned = plan(lectures, goal).flatMap(({ slots, beyondGoal }, i) => {
      lectures[i]!.beyondGoal = beyondGoal
      return slots.map((slot) => ({ lecture: lectures[i]!, ...slot }))
    })
    emit({ type: 'phase', phase: 'map', status: 'done', total: read.length })

    let courseFile: CourseFile = {
      format: 1,
      name: existing?.name ?? course.split('/').at(-1)!,
      goal,
      lectures: existing?.lectures ?? [],
    }
    const counters = new Map<string, number>()
    const nextId = (l: OpenLecture, c: Concept, kind: CardKind) => {
      const k = `${l.number}/${c.id}/${kind}`
      const n = (counters.get(k) ?? 0) + 1
      counters.set(k, n)
      return cardId(l.number, c.id, kind, n)
    }

    const written = { done: 0, total: planned.length }
    const inPlay = new Map(
      lectures.map((l) => [l, { passed: 0, total: planned.filter((s) => s.lecture === l).length }]),
    )
    emit({ type: 'phase', phase: 'write', status: 'started', total: planned.length })

    const filled = lectures.map((lecture, i) =>
      begin(
        (async () => {
          const r = ranked(-i)
          const items: Item[] = planned
            .filter((s) => s.lecture === lecture)
            .map((s, order) => ({
              ...s,
              id: nextId(s.lecture, s.concept, s.kind),
              order,
              slots: { kind: s.kind, front: '', back: '', extra: '' },
              problems: [],
            }))
          const byConcept = new Map<string, Item[]>()
          for (const item of items)
            byConcept.set(item.concept.id, [...(byConcept.get(item.concept.id) ?? []), item])
          const batches = [...byConcept.values()].flatMap((list) =>
            Array.from({ length: Math.ceil(list.length / CARDS_PER_CALL) }, (_, k) =>
              list.slice(k * CARDS_PER_CALL, (k + 1) * CARDS_PER_CALL),
            ),
          )
          const fill = async (batch: Item[]) => {
            const slots = await r.writer.fill(batch.map(jobOf))
            batch.forEach((item, idx) => {
              item.slots = slots[idx]!
              emit({
                type: 'progress',
                phase: 'write',
                done: ++written.done,
                total: written.total,
                lecture: lecture.number,
              })
            })
          }
          if (batches.length > 0) {
            await fill(batches[0]!)
            await each(batches.slice(1), fill)
          }
          return items
        })(),
      ),
    )

    const allWritten = begin(
      Promise.all(filled).then(() =>
        emit({ type: 'phase', phase: 'write', status: 'done', total: planned.length }),
      ),
    )
    let checkStarted = false
    const checked = lectures.map((lecture, i) =>
      begin(
        filled[i]!.then(async (items) => {
          if (!checkStarted) {
            checkStarted = true
            emit({ type: 'phase', phase: 'check', status: 'started', total: planned.length })
          }
          const r = ranked(-i)
          const accepted: Item[] = []
          const dropped: Item[] = []
          let pending = items
          for (let round = 0; pending.length > 0; round++) {
            const failing: Item[] = []
            for (const item of pending) {
              item.problems = validateSlots(item.slots, { model: true }).map((p) => p.message)
              if (item.problems.length > 0) failing.push(item)
              else {
                item.card = toCard(item.slots, {
                  id: item.id,
                  lecture: { number: lecture.number, title: lecture.title },
                  concept: { id: item.concept.id, name: item.concept.name },
                  slide: item.fact.slide,
                  slideLines: lecture.text[item.fact.slide - 1]!,
                })
                accepted.push(item)
              }
            }
            inPlay.set(lecture, {
              passed: accepted.length,
              total: accepted.length + failing.length + dropped.length,
            })
            const counts = [...inPlay.values()]
            emit({
              type: 'progress',
              phase: 'check',
              done: counts.reduce((s, c) => s + c.passed, 0),
              total: counts.reduce((s, c) => s + c.total, 0),
            })
            if (round === REPAIRS) {
              dropped.push(...failing)
              break
            }
            await each(failing, async (item) => {
              item.slots = await r.writer.repair(jobOf(item), item.slots, item.problems)
            })
            pending = failing
          }
          accepted.sort((x, y) => x.order - y.order)
          return { accepted, dropped }
        }),
      ),
    )

    for (const [i, lecture] of lectures.entries()) {
      const { accepted, dropped } = await checked[i]!
      dropClashes(existingCards, accepted, dropped)
      const lost = dropped.map((item) => ({
        concept: item.concept.name,
        kind: item.kind,
        front: item.slots.front,
        problems: item.problems,
      }))
      const cards = accepted.map((item) => item.card!)
      await writeCards(store, course, lecture.number, cards)
      const { number, title, file, slides, topics, leftOut } = lecture
      await writeJson(store, paths.lecture(course, number), {
        number,
        title,
        file,
        slides,
        topics,
        leftOut,
        dropped: lost,
      } satisfies Lecture)
      existingCards.push(...cards.map((card) => ({ id: card.id, card })))
      done.lectures.push({
        number,
        title,
        concepts: topics.flatMap((t) => t.concepts).length,
        cards: cards.length,
      })
      done.dropped += lost.length
      courseFile = {
        ...courseFile,
        lectures: [
          ...courseFile.lectures,
          { number, title, file, sha256: lecture.sha256, slides },
        ].sort((x, y) => x.number - y.number),
      }
      await writeJson(store, paths.course(course), courseFile)
    }

    await allWritten
    emit({ type: 'phase', phase: 'check', status: 'done', total: planned.length })
    emit({
      type: 'built',
      lectures: done.lectures,
      cards: done.lectures.reduce((sum, l) => sum + l.cards, 0),
      dropped: done.dropped,
      costUsd: meter.costUsd,
      durationMs: ports.now() - startedAt,
    })
  } catch (error) {
    await stop(error)
    throw error
  }
}

const jobOf = (item: Item): CardJob => ({
  context: item.lecture.cardContext,
  images: item.lecture.images.filter((image) => image.slide === item.fact.slide),
  concept: item.concept,
  fact: item.fact,
  kind: item.kind,
})

function dropClashes(
  existingCards: { id: string; card: Card }[],
  accepted: Item[],
  dropped: Item[],
): void {
  const seen = new Map<string, string>()
  const text = (card: Card) => {
    const f = cardFields(card)
    return htmlToText(f.Front ?? f.Text ?? '')
  }
  for (const { id, card } of existingCards) {
    const key = wordingKey(text(card))
    if (key && !seen.has(key)) seen.set(key, id)
  }
  for (let i = 0; i < accepted.length;) {
    const item = accepted[i]!
    const key = wordingKey(text(item.card!))
    const other = key ? seen.get(key) : undefined
    if (other) {
      accepted.splice(i, 1)
      item.problems = [`asks the same question as ${other}`]
      dropped.push(item)
    } else {
      if (key) seen.set(key, item.id)
      i++
    }
  }
}
