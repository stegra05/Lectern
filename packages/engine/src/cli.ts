#!/usr/bin/env node
/** CLI wrapper over the engine boundary (JSON lines to stdout). */

import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { ankiConnect } from './adapters/ankiconnect.ts'
import { memoryAnki } from './adapters/memory-anki.ts'
import { nodeStore } from './adapters/node-store.ts'
import { nodeTemplates } from './adapters/node-templates.ts'
import { offlineDecisions, offlineModel } from './adapters/offline.ts'
import { openaiDecisions, openaiModel } from './adapters/openai.ts'
import { pdfjsReader } from './adapters/pdfjs.ts'
import { createEngine, EngineError } from './api.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { goal: { type: 'string' }, model: { type: 'string' }, cap: { type: 'string' } },
})
const [type, folder] = positionals
if (!type || !['estimate', 'build', 'send'].includes(type) || !folder) {
  console.error('Usage: lectern-engine estimate|build|send <course folder> [--goal pass|good|top]')
  process.exit(2)
}

const fake = process.env.LECTERN_FAKE === '1'
const path = resolve(folder)
const command = {
  type,
  course: basename(path),
  ...(type === 'estimate' || type === 'build' ? { goal: values.goal } : {}),
  ...(type === 'build' ? { capUsd: values.cap ? Number(values.cap) : undefined } : {}),
}

try {
  const engine = createEngine({
    store: nodeStore(dirname(path)),
    pdf: pdfjsReader,
    model: fake ? offlineModel() : openaiModel(values.model),
    examModel: fake || values.model === 'gpt-6.1-terra' ? undefined : openaiModel('gpt-6.1-terra'),
    decisions: fake ? offlineDecisions() : openaiDecisions(),
    anki: fake ? memoryAnki() : ankiConnect(),
    templates: nodeTemplates(join(import.meta.dirname, '../anki')),
    now: Date.now,
  })
  await engine.run(command, (event) => {
    console.log(JSON.stringify(event))
    if (event.type === 'failed') process.exitCode = 1
  })
} catch (error) {
  const fix = error instanceof EngineError ? error.fix : 'Run the command again.'
  console.log(JSON.stringify({ type: 'failed', message: (error as Error).message, fix }))
  process.exitCode = 1
}
