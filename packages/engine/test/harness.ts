import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from 'vitest'
import {
  scriptedDecisions,
  scriptedModel,
  type ScriptedDecisions,
  type ScriptedModel,
} from '../src/adapters/fake.ts'
import { memoryAnki } from '../src/adapters/memory-anki.ts'
import { nodeStore } from '../src/adapters/node-store.ts'
import { offlineDecisions, offlineModel } from '../src/adapters/offline.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { createEngine, type Event, type Ports } from '../src/api.ts'
import { withFields } from '../src/cards/model.ts'
import { readCards } from '../src/course.ts'
import type { ModelPort, ModelRequest, PdfPort } from '../src/ports.ts'
import { decisions, script, SLIDES } from './fixtures.ts'
import { addSlides, tempRoot, templates } from './helpers.ts'

const readCache = new Map<string, string[][]>()
const renderCache = new Map<string, string>()

const hashBytes = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** Memoizes successful PDF reads and renders across tests; failures pass straight through. */
const cachedPdfReader: PdfPort = {
  async readSlides(data) {
    const key = hashBytes(data)
    const hit = readCache.get(key)
    if (hit) return hit.map((lines) => [...lines])
    const slides = await pdfjsReader.readSlides(data)
    readCache.set(
      key,
      slides.map((lines) => [...lines]),
    )
    return slides
  },
  async renderSlides(data, slides) {
    const key = hashBytes(data)
    const missing = [...new Set(slides)].filter((n) => !renderCache.has(`${key}:${n}`))
    if (missing.length > 0) {
      for (const img of await pdfjsReader.renderSlides(data, missing)) {
        renderCache.set(`${key}:${img.slide}`, img.png)
      }
    }
    return slides.map((slide) => ({ slide, png: renderCache.get(`${key}:${slide}`)! }))
  },
}

export function onlyLecture2Costs(dollars: number): RunOptions {
  const ofLecture2 = (r: ModelRequest) => r.context.startsWith('Lecture 02')
  return {
    costPerCall: (r) => (ofLecture2(r) ? dollars : 0),
    script: async (r) => {
      if (ofLecture2(r)) await new Promise((resolve) => setTimeout(resolve, 200))
      return script(r)
    },
  }
}

interface RunOptions {
  costPerCall?: number | ((request: ModelRequest) => number)
  price?: ModelPort['price']
  examModel?: ModelPort
  script?: (request: ModelRequest) => unknown
  decide?: Parameters<typeof scriptedDecisions>[0]
}

export function offlineEnv() {
  let root = ''
  let anki = memoryAnki()
  const reset = async (sub = 'library') => {
    const top = await tempRoot()
    root = sub ? join(top, sub) : top
    anki = memoryAnki()
    return { top, root }
  }
  const run = async (
    command: unknown,
    overrides: Partial<Ports> = {},
    signal?: AbortSignal,
    onEvent?: (e: Event) => void,
  ): Promise<Event[]> => {
    const events: Event[] = []
    await createEngine({
      store: nodeStore(root),
      pdf: cachedPdfReader,
      model: offlineModel(),
      decisions: offlineDecisions(),
      anki,
      templates,
      now: Date.now,
      ...overrides,
    }).run(
      command,
      (e) => {
        events.push(e)
        onEvent?.(e)
      },
      signal,
    )
    return events
  }
  const last = async (command: unknown, overrides?: Partial<Ports>) =>
    (await run(command, overrides)).at(-1)!
  const only = async <T extends Event['type']>(
    command: unknown,
    type: T,
    overrides?: Partial<Ports>,
  ) => {
    const events = await run(command, overrides)
    expect(events.map((e) => e.type)).toEqual([type])
    return events[0] as Extract<Event, { type: T }>
  }
  return {
    get root() {
      return root
    },
    get anki() {
      return anki
    },
    reset,
    run,
    last,
    only,
  }
}

export function pipeline() {
  let root = ''
  let model: ScriptedModel
  let decider: ScriptedDecisions

  const text = (path: string) => readFile(join(root, 'course', path), 'utf8')
  const json = async <T = unknown>(path: string) => JSON.parse(await text(path)) as T
  const cards = async (lecture: string) =>
    (await readCards(nodeStore(root), 'course', Number(lecture))).map((c) => withFields(c))

  return {
    get root() {
      return root
    },
    get model() {
      return model
    },
    get decider() {
      return decider
    },
    text,
    json,
    cards,
    card: async (lecture: string, id: string) => (await cards(lecture)).find((c) => c.id === id)!,
    calls: (task: string) => model.requests.filter((r) => r.task === task),
    about: (fact: string) => (r: { prompt: string }) => r.prompt.includes(`Fact to test: ${fact}`),
    courseOf: async (...files: string[]): Promise<void> => {
      root = await tempRoot()
      for (const file of files) await addSlides(root, file, SLIDES[file]!)
    },
    run: async (command: unknown, options: RunOptions = {}): Promise<Event[]> => {
      model = scriptedModel(options.script ?? script, options.costPerCall)
      if (options.price) Object.assign(model, { price: options.price })
      decider = scriptedDecisions(options.decide ?? decisions)
      let clock = Date.UTC(2026, 10, 14)
      const events: Event[] = []
      await createEngine({
        store: nodeStore(root),
        pdf: cachedPdfReader,
        model,
        examModel: options.examModel,
        decisions: decider,
        anki: memoryAnki(),
        templates,
        now: () => (clock += 1000),
      }).run(command, (event) => events.push(event))
      return events
    },
  }
}
