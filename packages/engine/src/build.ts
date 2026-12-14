/** Build and estimate commands: read slides -> map/label/exams/plan -> write -> check/save. */

import type { BuildCommand, Emit, EstimateCommand, Event } from './commands.ts'
import { createAsk, type AskModel, type Decide, type Meter } from './ask.ts'
import {
  cardFields,
  cardId,
  findClashes,
  htmlToText,
  questionAndAnswer,
  slideRange,
  slug,
  toCard,
  two,
  type Card,
} from './cards/model.ts'
import { GOAL_PRESETS, type Draft, type Goal, type Role } from './cards/roles.ts'
import { fromDraft } from './cards/slots.ts'
import { leansOnSlides, saysNothing, tooLong, validateDraft } from './cards/validate.ts'
import { estimate, LOW_TEXT_CHARS, shownEuros } from './cost.ts'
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
  type Decision,
  type Dropped,
  type Fact,
  type Lecture,
  type Run,
  type StepTime,
} from './course.ts'
import {
  ask,
  cardInput,
  chosen,
  EXAM_CONTEXT_THRESHOLD,
  FACT_KINDS,
  factInput,
  ORGANISATION_THRESHOLD,
  probability,
  questionInput,
  score,
} from './decide.ts'
import { cannotRead, EngineError, orUnreadable, type Unreadable } from './errors.ts'
import {
  askAnswer,
  askFamilies,
  askOffSlideAnswer,
  askQuestions,
  type Answer,
  type ExamsFile,
  type Family,
} from './exams.ts'
import { askGroups, askSlide, factId, slidesBlock } from './mapper.ts'
import { budget, plan } from './plan.ts'
import { MAX_DECISION_IMAGES, type Ports, type SlideImage } from './ports.ts'
import { CONCEPT as preset } from './presets.ts'
import { slideText } from './slides.ts'
import { fromGroups, mergeNearDuplicateFacts, settleMap } from './tree.ts'
import { CARDS_PER_CALL, createWriter, type CardJob, type Slots, type Writer } from './writer.ts'

const REPAIRS = 2
const SPLIT_INTO = 3
const CHAIN = 1
const ORGANISATION = 'is about the organisation of the course, not its subject'
const NEEDS_EXAM_CONTEXT =
  'this exam card depends on an unseen scenario, query, or options list from the paper'

type Phase = 'read' | 'map' | 'write' | 'check'
type Step =
  'slides' | 'groups' | 'kinds' | 'worth' | 'exams' | 'fill' | 'organisation' | 'rewrite' | 'save'

interface ReadLecture {
  number: number
  file: string
  sha256: string
  text: string[][]
  pictures: SlideImage[]
  images: SlideImage[]
}

interface OpenLecture extends Lecture, ReadLecture {
  context: string
  cardContext: string
  beyondGoal: Concept[]
}

interface Item {
  id: string
  order: number
  lecture: OpenLecture
  concept: Concept
  fact: Fact
  role: Role
  slots: Slots
  part: boolean
  problems: string[]
  card?: Card
}

type Vocabulary = Map<string, { name: string; lecture: number }>
type BuiltLecture = Extract<Event, { type: 'built' }>['lectures'][number]
type Runner = { model: AskModel; examModel: AskModel; decide: Decide; writer: Writer }

const each = <T, R>(items: T[], work: (item: T) => Promise<R>) => Promise.all(items.map(work))
const begin = <T>(work: Promise<T>) => {
  void work.catch(() => undefined)
  return work
}

async function survey(ports: Ports, command: BuildCommand | EstimateCommand) {
  const { store, pdf, model, examModel, decisions } = ports
  const course = command.course
  const existing = await readJson<CourseFile>(store, paths.course(course))
  const goal: Goal = command.goal ?? existing?.goal ?? 'good'
  const files = inCourseOrder(await store.list(paths.slides(course)))
  if (files.length === 0) {
    throw new EngineError(
      `No PDF found in ${paths.slides(course)}.`,
      'Put one PDF per lecture into the slides folder of the course.',
    )
  }
  const known = new Set(existing?.lectures.map((l) => l.file))
  const fresh = files.filter((f) => !known.has(f))
  const numbers = assignNumbers(existing?.lectures.map((l) => l.number) ?? [], fresh)

  const unreadable: { file: string; why: Unreadable }[] = []
  const lectures: ReadLecture[] = []
  for (const [i, file] of fresh.entries()) {
    const bytes = await store.readBytes(`${paths.slides(course)}/${file}`)
    const slides = await orUnreadable(
      (async () => {
        const text = await slideText(pdf, bytes)
        return {
          text,
          pictures: await pdf.renderSlides(
            bytes,
            text.map((_, s) => s + 1),
          ),
        }
      })(),
    )
    if (typeof slides === 'string') {
      unreadable.push({ file, why: slides })
      continue
    }
    const { text, pictures } = slides
    lectures.push({
      number: numbers[i]!,
      file,
      sha256: await sha256(bytes),
      text,
      pictures,
      images: pictures.filter((_, s) => text[s]!.join(' ').length < LOW_TEXT_CHARS),
    })
  }

  const read = (await readJson<ExamsFile>(store, paths.examsFile(course)))?.papers ?? []
  const paperNames = (await store.list(paths.exams(course)))
    .filter((n) => /\.pdf$/i.test(n) && !read.some((p) => p.file === n))
    .sort()
  const papers: { name: string; pages: string[][] }[] = []
  for (const name of paperNames) {
    const pages = await orUnreadable(
      pdf.readSlides(await store.readBytes(`${paths.exams(course)}/${name}`)),
    )
    if (typeof pages === 'string') unreadable.push({ file: name, why: pages })
    else papers.push({ name, pages })
  }

  const sizes = lectures.map((l) => ({
    chars: l.text.flat().join(' ').length,
    slides: l.text.length,
    images: l.images.length,
  }))
  const exams = {
    papers: lectures.length > 0 ? papers.length : 0,
    chars: papers.reduce((sum, p) => sum + p.pages.flat().join(' ').length, 0),
  }
  return {
    course,
    existing,
    goal,
    lectures,
    papers,
    estimate: {
      ...estimate(
        sizes,
        goal,
        {
          model: model.price,
          examModel: examModel && examModel !== model ? examModel.price : undefined,
          decisions: decisions.price,
        },
        exams,
      ),
      unreadable,
    },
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
  const { store, now } = ports
  const startedAt = now()
  const phaseMs = { read: 0, map: 0, write: 0, check: 0 }
  const steps: Partial<Record<Step, StepTime>> = {}
  const phase = async <T>(name: Phase, total: number, work: () => Promise<T>) => {
    emit({ type: 'phase', phase: name, status: 'started', total })
    const start = now()
    const result = await work()
    phaseMs[name] += now() - start
    emit({ type: 'phase', phase: name, status: 'done', total })
    return result
  }

  const meter: Meter = {
    calls: 0,
    decisions: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  }
  emit({ type: 'phase', phase: 'read', status: 'started', total: 0 })
  const readStart = now()
  const {
    course,
    existing,
    goal,
    lectures: read,
    papers: freshPapers,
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
  const {
    model: baseModel,
    examModel: baseExamModel,
    decide: baseDecide,
    stop,
  } = createAsk(ports, meter, capUsd, signal)
  phaseMs.read = now() - readStart
  emit({ type: 'phase', phase: 'read', status: 'done', total: read.length })

  const root: Runner = {
    model: baseModel,
    examModel: baseExamModel,
    decide: baseDecide,
    writer: createWriter(baseModel, preset),
  }
  const ranked = (r: Runner, priority: number): Runner => {
    const model: AskModel = (req, schema, own) => r.model(req, schema, own ?? priority)
    const examModel: AskModel = (req, schema, own) => r.examModel(req, schema, own ?? priority)
    const decide: Decide = (req, own) => r.decide(req, own ?? priority)
    return { model, examModel, decide, writer: createWriter(model, preset) }
  }
  async function step<T>(r: Runner, name: Step, work: (r: Runner) => Promise<T>): Promise<T> {
    const time = (steps[name] ??= { ms: 0, calls: 0, callMs: 0, slowestMs: 0 })
    const clock = async <R>(call: () => Promise<R>): Promise<R> => {
      const start = now()
      try {
        return await call()
      } finally {
        const ms = now() - start
        time.calls++
        time.callMs += ms
        time.slowestMs = Math.max(time.slowestMs, ms)
      }
    }
    const model: AskModel = (req, schema, priority) => clock(() => r.model(req, schema, priority))
    const examModel: AskModel = (req, schema, priority) =>
      clock(() => r.examModel(req, schema, priority))
    const decide: Decide = (req, priority) =>
      req.questions.length === 0 ? r.decide(req, priority) : clock(() => r.decide(req, priority))
    const start = now()
    try {
      return await work({ model, examModel, decide, writer: createWriter(model, preset) })
    } finally {
      time.ms += now() - start
    }
  }

  const done = { lectures: [] as BuiltLecture[], dropped: 0 }
  const cardsDone = () => done.lectures.reduce((sum, l) => sum + l.cards, 0)
  let recorded = false
  const record = async (failed: boolean) => {
    if (recorded) return
    recorded = true
    const run: Run = {
      run: (await store.list(paths.runs(course))).length + 1,
      startedAt: new Date(startedAt).toISOString(),
      model: ports.model.model,
      decisionModel: ports.decisions.model,
      ...(failed ? { failed: true as const } : {}),
      goal,
      lectures: done.lectures.map((l) => l.number),
      cards: cardsDone(),
      dropped: done.dropped,
      ...meter,
      costEur: shownEuros(meter.costUsd),
      estimateUsd: estimated.costUsd,
      durationMs: now() - startedAt,
      phaseMs,
      steps,
    }
    await writeJson(store, `${paths.runs(course)}/${String(run.run).padStart(3, '0')}.json`, run)
  }

  const kindsOf = async (
    r: Runner,
    source: { context: string; images: SlideImage[] },
    facts: Fact[],
  ) => {
    const answers: Awaited<ReturnType<Decide>> = []
    for (let start = 0; start < facts.length;) {
      const pictured = new Map<number, SlideImage>()
      let end = start
      for (; end < facts.length; end++) {
        const slide = facts[end]!.slide
        const image = source.images.find((c) => c.slide === slide)
        if (!image || pictured.has(slide)) continue
        if (pictured.size === MAX_DECISION_IMAGES) break
        pictured.set(slide, image)
      }
      answers.push(
        ...(await r.decide({
          context: source.context,
          images: [...pictured.values()].sort((x, y) => x.slide - y.slide),
          questions: facts.slice(start, end).map((f) => ask.factKind(f.text)),
        })),
      )
      start = end
    }
    return answers
  }

  const counters = new Map<string, number>()
  const nextId = (lecture: OpenLecture, concept: Concept, role: Role) => {
    const key = `${lecture.number}/${concept.id}/${role}`
    const n = (counters.get(key) ?? 0) + 1
    counters.set(key, n)
    return cardId(lecture.number, concept.id, role, n)
  }

  try {
    const earlier: Vocabulary = new Map()
    const existingCards: { id: string; card: Card }[] = []
    for (const { number } of existing?.lectures ?? []) {
      const lecture = await readJson<Lecture>(store, paths.lecture(course, number))
      for (const concept of lecture?.topics.flatMap((t) => t.concepts) ?? []) {
        if (!earlier.has(concept.id))
          earlier.set(concept.id, { name: concept.name, lecture: number })
      }
      for (const card of await readCards(store, course, number))
        existingCards.push({ id: card.id, card })
    }

    const { lectures, exams, planned } = await phase('map', read.length, async () => {
      const found = read.map((lecture, i) =>
        begin(
          step(ranked(root, -i), 'slides', async (r) => {
            const context = slidesBlock(`Lecture file: ${lecture.file}`, lecture.text, [])
            const slide = (s: number) => ({
              number: s + 1,
              lines: lecture.text[s]!,
              image: lecture.pictures[s]!,
            })
            const first = await askSlide(r.model, context, slide(0), preset.mapRules)
            const rest = await each(
              lecture.text.slice(1).map((_, idx) => idx + 2),
              (n) => askSlide(r.model, context, slide(n - 1), preset.mapRules),
            )
            return [first, ...rest].flat()
          }),
        ),
      )
      const papers = begin(
        step(ranked(root, -read.length), 'exams', (r) =>
          each(freshPapers, async ({ name, pages }) => ({
            file: name,
            questions: await askQuestions(r.model, name.replace(/\.pdf$/i, ''), pages),
          })),
        ),
      )

      const lectures: OpenLecture[] = []
      const labelled: Promise<void>[] = []
      for (const [i, lecture] of read.entries()) {
        const source = {
          context: slidesBlock(`Lecture file: ${lecture.file}`, lecture.text, lecture.images),
          images: lecture.images,
        }
        const slideFacts = await found[i]!
        const grouping = await step(ranked(root, CHAIN), 'groups', (r) =>
          askGroups(
            r.model,
            source,
            slideFacts,
            preset.mapRules,
            [...earlier.values()].map((c) => c.name),
          ),
        )
        const settled = settleMap(fromGroups(slideFacts, grouping, factId), {
          slides: lecture.text.length,
          earlier,
          fallbackTitle: titleFromFile(lecture.file, lecture.number),
        })
        for (const concept of settled.topics.flatMap((t) => t.concepts)) {
          if (!earlier.has(concept.id))
            earlier.set(concept.id, { name: concept.name, lecture: lecture.number })
        }
        const open: OpenLecture = {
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
        }
        labelled.push(
          begin(
            (async () => {
              const r = ranked(root, -i)
              const concepts = open.topics.flatMap((t) => t.concepts)
              const facts = concepts.flatMap((c) => c.facts)
              await Promise.all([
                step(r, 'kinds', async (r) => {
                  const kinds = await kindsOf(r, source, facts)
                  facts.forEach((f, idx) => (f.kind = chosen(kinds[idx], FACT_KINDS, 'definition')))
                }),
                step(r, 'worth', (r) =>
                  each(
                    concepts.flatMap((c) => c.facts.map((f) => ({ c, f }))),
                    async ({ c, f }) => {
                      const [ans] = await r.decide({
                        context: factInput(c.name, f.text),
                        images: [],
                        questions: [ask.worth()],
                      })
                      const w = score(ans)
                      if (w !== null) f.worth = Math.round(w * 100) / 100
                    },
                  ),
                ),
              ])
            })(),
          ),
        )
        lectures.push(open)
        emit({
          type: 'progress',
          phase: 'map',
          done: i + 1,
          total: read.length,
          lecture: lecture.number,
        })
      }

      const exams = await step(root, 'exams', async (r) => {
        const savedExams = (await readJson<ExamsFile>(store, paths.examsFile(course))) ?? {
          papers: [],
        }
        const loadedPapers = await papers
        const tally = { questions: 0, papers: 0, families: 0, fromSlides: 0, skipped: 0 }
        const file: ExamsFile = { papers: [...savedExams.papers, ...loadedPapers] }
        const questions = loadedPapers.flatMap((p) => p.questions)
        if (questions.length === 0) return { file, tally }
        const places = lectures.map((l) => ({
          number: l.number,
          title: l.title,
          concepts: l.topics.flatMap((t) => t.concepts).map((c) => c.name),
        }))
        const families = await askFamilies(r.model, questions, places)
        const answered = await each(families, async (family) => {
          const lecture = lectures.find((l) => l.number === family.lecture)!
          let answer = await askAnswer(r.model, lecture, family)
          const onSlide = answer.fromSlides && answer.slide >= 1 && answer.slide <= lecture.slides
          if (answer.standalone && !onSlide && ports.examModel && ports.examModel !== ports.model) {
            const upgraded = await askOffSlideAnswer(
              r.examModel,
              { context: lecture.cardContext },
              family,
            )
            answer = { ...upgraded, fromSlides: false, slide: 0 }
          }
          return { family, lecture, answer }
        })
        const added = new Map<OpenLecture, Fact[]>()
        for (const { family, lecture, answer } of answered) {
          if (!answer.standalone || answer.answer.trim() === '') {
            tally.skipped++
            continue
          }
          added.set(lecture, [...(added.get(lecture) ?? []), examFact(lecture, family, answer)])
        }
        await each([...added], async ([lecture, facts]) => {
          const kinds = await kindsOf(r, lecture, facts)
          facts.forEach((f, idx) => (f.kind = chosen(kinds[idx], FACT_KINDS, 'definition')))
        })
        const all = [...added.values()].flat()
        Object.assign(tally, {
          questions: questions.length,
          papers: loadedPapers.length,
          families: all.length,
          fromSlides: all.filter((f) => f.exam!.fromSlides).length,
        })
        return { file, tally }
      })
      await Promise.all(labelled)
      for (const lecture of lectures) lecture.topics = mergeNearDuplicateFacts(lecture.topics)
      const planned: { lecture: OpenLecture; concept: Concept; fact: Fact; role: Role }[] = []
      plan(lectures, goal, preset).forEach(({ slots, beyondGoal }, i) => {
        lectures[i]!.beyondGoal = beyondGoal
        planned.push(...slots.map((slot) => ({ lecture: lectures[i]!, ...slot })))
      })
      return { lectures, exams, planned }
    })

    const builtIds = new Set(lectures.map((l) => l.number))
    const decisions: Decision[] = existing?.lectures.length
      ? ((await readJson<Decision[]>(store, paths.decisions(course))) ?? []).filter(
          (d) => d.lecture === null || !builtIds.has(d.lecture),
        )
      : [
          {
            lecture: null,
            kind: 'goal',
            text: `Goal "${GOAL_PRESETS[goal].label}": the facts worth most get a card, at most ${GOAL_PRESETS[goal].cardsPerSlide} per slide.`,
          },
        ]
    const savedFile: CourseFile = {
      format: 1,
      name: existing?.name ?? course.split('/').at(-1)!,
      goal,
      lectures: existing?.lectures ?? [],
    }
    const allowed = budget(
      goal,
      lectures.reduce((sum, l) => sum + l.slides, 0),
    )

    const written = { done: 0, total: planned.length }
    const inPlay = new Map(
      lectures.map((l) => [l, { passed: 0, total: planned.filter((s) => s.lecture === l).length }]),
    )
    const jobOf = (item: Item): CardJob => ({
      context: item.lecture.cardContext,
      images: item.lecture.images.filter((img) => img.slide === item.fact.slide),
      concept: item.concept,
      fact: item.fact,
      role: item.role,
    })
    const draftOf = (item: Item): Draft => ({
      concept: item.concept.name,
      role: item.role,
      slide: item.fact.slide,
      ...item.slots,
    })

    emit({ type: 'phase', phase: 'write', status: 'started', total: planned.length })
    const writeStart = now()
    let checkStart: number | undefined
    const filled = lectures.map((lecture, i) =>
      begin(
        step(ranked(root, -i), 'fill', async (r) => {
          const empty: Slots = { front: '', answers: [], labels: [], extra: '', code: '' }
          const drafted: Item[] = planned
            .filter((s) => s.lecture === lecture)
            .map((slot, order) => ({
              ...slot,
              id: nextId(slot.lecture, slot.concept, slot.role),
              order,
              slots: empty,
              part: false,
              problems: [],
            }))
          const byConcept = new Map<string, Item[]>()
          for (const item of drafted) {
            const key = `${item.lecture.number}/${item.concept.id}`
            byConcept.set(key, [...(byConcept.get(key) ?? []), item])
          }
          const batches = [...byConcept.values()].flatMap((items) =>
            Array.from({ length: Math.ceil(items.length / CARDS_PER_CALL) }, (_, k) =>
              items.slice(k * CARDS_PER_CALL, (k + 1) * CARDS_PER_CALL),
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
                lecture: item.lecture.number,
              })
            })
          }
          if (batches.length > 0) await fill(batches[0]!)
          await each(batches.slice(1), fill)
          return drafted
        }),
      ),
    )
    const allWritten = begin(
      Promise.all(filled).then(() => {
        phaseMs.write = now() - writeStart
        emit({ type: 'phase', phase: 'write', status: 'done', total: planned.length })
      }),
    )

    const checked = lectures.map((lecture, i) =>
      begin(
        filled[i]!.then(async (items) => {
          if (checkStart === undefined) {
            checkStart = now()
            emit({ type: 'phase', phase: 'check', status: 'started', total: planned.length })
          }
          const r = ranked(root, -i)
          const accepted: Item[] = []
          const dropped: Item[] = []
          let pending = items
          for (let round = 0; pending.length > 0; round++) {
            const failing: Item[] = []
            const passing: Item[] = []
            for (const item of pending) {
              const text = item.lecture.text
              item.problems = validateDraft(draftOf(item), {
                slides: item.concept.slides,
                slideText: (s) => text[s - 1]?.join('\n'),
                seenAsImage: (s) => item.lecture.images.some((img) => img.slide === s),
              })
              if (item.problems.length === 0)
                item.problems = [...leansOnSlides(draftOf(item)), ...saysNothing(draftOf(item))]
              if (item.problems.length > 0) {
                failing.push(item)
                continue
              }
              const { exam } = item.fact
              item.card = toCard(fromDraft(draftOf(item)), {
                id: item.id,
                lecture: { number: item.lecture.number, title: item.lecture.title },
                concept: { id: item.concept.id, name: item.concept.name },
                slide: item.fact.slide,
                slideLines: text[item.fact.slide - 1]!,
                ...(exam ? { exam: { papers: exam.papers, fromSlides: exam.fromSlides } } : {}),
              })
              passing.push(item)
            }
            await step(r, 'organisation', (r) =>
              each(passing, async (item) => {
                const { question, answer } = questionAndAnswer(item.card!)
                const [verdict] = await r.decide({
                  context: cardInput(question, answer),
                  images: [],
                  questions: [ask.organisation()],
                })
                const p = probability(verdict)
                if (p !== null && p >= ORGANISATION_THRESHOLD) {
                  item.problems = [ORGANISATION]
                  return
                }
                if (item.fact.exam && item.role !== 'cloze-list') {
                  const [examVerdict] = await r.decide({
                    context: questionInput(item.role, question),
                    images: [],
                    questions: [ask.needsExamContext()],
                  })
                  const ep = probability(examVerdict)
                  if (ep !== null && ep >= EXAM_CONTEXT_THRESHOLD) {
                    item.problems = [NEEDS_EXAM_CONTEXT]
                  }
                }
              }),
            )
            for (const item of passing) (item.problems.length > 0 ? dropped : accepted).push(item)
            inPlay.set(lecture, {
              passed: accepted.length,
              total: accepted.length + failing.length + dropped.length,
            })
            const counts = [...inPlay.values()]
            emit({
              type: 'progress',
              phase: 'check',
              done: counts.reduce((sum, c) => sum + c.passed, 0),
              total: counts.reduce((sum, c) => sum + c.total, 0),
            })
            if (round === REPAIRS) {
              dropped.push(...failing)
              break
            }
            const parts = await step(r, 'rewrite', (r) =>
              each(failing, async (item) => {
                if (!item.part && tooLong(draftOf(item)))
                  return r.writer.split(jobOf(item), item.slots, item.problems)
                item.slots = await r.writer.repair(jobOf(item), item.slots, item.problems)
                return null
              }),
            )
            pending = failing.flatMap((item, idx) => {
              const split = parts[idx]
              if (!split) return [item]
              if (split.length === 0) {
                dropped.push(item)
                return []
              }
              return split.slice(0, SPLIT_INTO).map((slots, k) => ({
                ...item,
                id: k === 0 ? item.id : nextId(item.lecture, item.concept, item.role),
                order: item.order + k / (SPLIT_INTO + 1),
                slots,
                part: true,
              }))
            })
          }
          accepted.sort((x, y) => x.order - y.order)
          return { accepted, dropped }
        }),
      ),
    )

    for (const [i, lecture] of lectures.entries()) {
      const { accepted, dropped } = await checked[i]!
      const textOf = (card: Card) => {
        const f = cardFields(card)
        return htmlToText(f.Front ?? f.Text ?? '')
      }
      const clashes = findClashes(
        existingCards.map(({ id, card }) => ({ id, text: textOf(card) })),
        accepted.map((item) => ({ id: item.id, text: textOf(item.card!) })),
      )
      for (const [id, other] of clashes.same) {
        const item = accepted.splice(
          accepted.findIndex((c) => c.id === id),
          1,
        )[0]!
        item.problems = [`asks the same question as ${other}`]
        dropped.push(item)
      }
      done.lectures.push(
        await step(root, 'save', async () => {
          const lost: Dropped[] = dropped.map((item) => ({
            concept: item.concept.name,
            role: item.role,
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
          decisions.push(
            ...account(
              lecture,
              allowed,
              new Set(accepted.map((item) => item.concept)),
              lost.length,
            ),
          )
          await writeJson(store, paths.decisions(course), decisions)
          existingCards.push(...cards.map((card) => ({ id: card.id, card })))
          return {
            number,
            title,
            concepts: topics.flatMap((t) => t.concepts).length,
            cards: cards.length,
          }
        }),
      )
      done.dropped += dropped.length
      if (i === lectures.length - 1) {
        if (exams.file.papers.length > 0)
          await writeJson(store, paths.examsFile(course), exams.file)
        if (exams.tally.families > 0 || exams.tally.skipped > 0) {
          const skipped =
            exams.tally.skipped > 0
              ? ` ${exams.tally.skipped} depended on an exam scenario and were left out.`
              : ''
          decisions.push({
            lecture: null,
            kind: 'exams',
            text: `${exams.tally.questions} questions from ${exams.tally.papers} past papers came down to ${exams.tally.families} questions that get a card first. The slides answer ${exams.tally.fromSlides} of them; ${exams.tally.families - exams.tally.fromSlides} the model answered from what it knows, and those cards say so.${skipped}`,
          })
          await writeJson(store, paths.decisions(course), decisions)
        }
      }
      savedFile.lectures = [
        ...savedFile.lectures,
        {
          number: lecture.number,
          title: lecture.title,
          file: lecture.file,
          sha256: lecture.sha256,
          slides: lecture.slides,
        },
      ].sort((x, y) => x.number - y.number)
      await writeJson(store, paths.course(course), savedFile)
      phaseMs.check = now() - checkStart!
    }
    await allWritten
    emit({ type: 'phase', phase: 'check', status: 'done', total: planned.length })
    await record(false)
    emit({
      type: 'built',
      lectures: done.lectures,
      cards: cardsDone(),
      dropped: done.dropped,
      costUsd: meter.costUsd,
      durationMs: now() - startedAt,
    })
  } catch (error) {
    await stop(error)
    await record(true).catch(() => undefined)
    throw error
  }
}

function account(
  lecture: OpenLecture,
  allowed: number,
  withCards: Set<Concept>,
  dropped: number,
): Decision[] {
  const name = `${two(lecture.number)} ${lecture.title}`
  const out: Decision[] = []
  const add = (kind: Decision['kind'], text: string) =>
    out.push({ lecture: lecture.number, kind, text })
  const names = (concepts: Concept[]) => concepts.map((c) => `"${c.name}"`).join(', ')
  const byReason = new Map<string, number[]>()
  for (const { slide, reason } of lecture.leftOut)
    byReason.set(reason, [...(byReason.get(reason) ?? []), slide])
  for (const [reason, slides] of byReason)
    add('left-out', `No cards for ${slideRange(slides)} in ${name}: ${reason.toLowerCase()}.`)
  if (lecture.beyondGoal.length > 0) {
    add(
      'beyond-goal',
      `No cards in ${name} for ${names(lecture.beyondGoal)}: the goal allows ${allowed} cards in this build, and other facts are worth more.`,
    )
  }
  const concepts = lecture.topics.flatMap((t) => t.concepts)
  for (const concept of concepts.filter((c) => c.since !== undefined)) {
    add(
      'recurring',
      `"${concept.name}" comes up again in ${name}: one more card on top of lecture ${two(concept.since!)}.`,
    )
  }
  const bare = concepts.filter((c) => !withCards.has(c) && !lecture.beyondGoal.includes(c))
  if (bare.length > 0)
    add('no-card', `No card in ${name} for ${names(bare)}: no card passed the checks.`)
  if (dropped > 0)
    add(
      'dropped',
      `${dropped === 1 ? '1 card' : `${dropped} cards`} dropped in ${name}. The reasons are listed with the lecture.`,
    )
  return out
}

function examFact(lecture: OpenLecture, family: Family, answer: Answer): Fact {
  const concepts = lecture.topics.flatMap((t) => t.concepts)
  const name = family.concept || family.question
  let concept = concepts.find((c) => c.name.toLowerCase() === name.toLowerCase())
  if (!concept) {
    let id = slug(name) || 'exam-question'
    while (concepts.some((c) => c.id === id)) id = `${id}-2`
    concept = { id, name, slides: [], facts: [] }
    if (lecture.topics.length === 0) lecture.topics.push({ name: lecture.title, concepts: [] })
    lecture.topics.at(-1)!.concepts.push(concept)
  }
  const onSlide = answer.fromSlides && answer.slide >= 1 && answer.slide <= lecture.slides
  const slide = onSlide ? answer.slide : (concept.slides[0] ?? 1)
  const fact: Fact = {
    text: answer.answer.trim(),
    slide,
    kind: 'definition',
    ...(answer.items > 0 ? { items: answer.items } : {}),
    exam: { question: family.question, papers: family.papers, fromSlides: onSlide },
  }
  concept.facts.unshift(fact)
  if (!concept.slides.includes(slide))
    concept.slides = [...concept.slides, slide].sort((a, b) => a - b)
  return fact
}
