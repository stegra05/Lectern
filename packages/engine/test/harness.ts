import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { memoryAnki, type MemoryAnki } from '../src/adapters/memory-anki.ts'
import { nodeStore } from '../src/adapters/node-store.ts'
import { nodeTemplates } from '../src/adapters/node-templates.ts'
import { offlineModel } from '../src/adapters/offline.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { createEngine, type Event } from '../src/api.ts'
import type { ModelPort, ModelRequest, Ports } from '../src/ports.ts'

export async function makePdf(slides: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const lines of slides) {
    const page = doc.addPage([600, 400])
    lines.forEach((line, i) => {
      page.drawText(line, { x: 40, y: 350 - i * 24, size: 12, font })
    })
  }
  return new Uint8Array(await doc.save())
}

export async function tempRoot(prefix = 'lectern-test-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

export const templates = nodeTemplates(join(import.meta.dirname, '../anki'))

export function scriptedModel(
  reply: (request: ModelRequest) => unknown,
  costPerCall = 0.01,
): ModelPort & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = []
  return {
    model: 'scripted',
    price: { input: 0.1, cachedInput: 0.01, output: 0.5, fast: 2 },
    requests,
    complete(request) {
      requests.push(request)
      const result = reply(request)
      request.onUsage({
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 20,
        costUsd: costPerCall,
      })
      return Promise.resolve(result)
    },
  }
}

export async function runCourse(
  course: string,
  slides: Record<string, string[][]>,
  overrides: Partial<Ports> = {},
) {
  const root = await tempRoot()
  const store = overrides.store ?? nodeStore(root)
  const anki: MemoryAnki = memoryAnki()
  const ports: Ports = {
    store,
    pdf: pdfjsReader,
    model: offlineModel(),
    anki,
    templates,
    now: Date.now,
    ...overrides,
  }
  const engine = createEngine(ports)
  await engine.run({ type: 'create', name: course }, () => {})
  const files = await Promise.all(
    Object.entries(slides).map(async ([name, pages]) => ({ name, data: await makePdf(pages) })),
  )
  await engine.run({ type: 'add', course, files }, () => {})
  const events: Event[] = []
  await engine.run({ type: 'build', course }, (e) => events.push(e))
  return { root, store, anki, ports, engine, events }
}
