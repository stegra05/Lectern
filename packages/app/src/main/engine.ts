import { writeFile } from 'node:fs/promises'
import { createEngine, type Engine } from '@lectern/engine'
import { ankiConnect } from '@lectern/engine/adapters/ankiconnect'
import { memoryAnki, type MemoryAnki } from '@lectern/engine/adapters/memory-anki'
import { nodeStore } from '@lectern/engine/adapters/node-store'
import { nodeTemplates } from '@lectern/engine/adapters/node-templates'
import { offlineDecisions, offlineModel } from '@lectern/engine/adapters/offline'
import { openaiDecisions, openaiModel } from '@lectern/engine/adapters/openai'
import { pdfjsReader } from '@lectern/engine/adapters/pdfjs'

export interface EngineOptions {
  courses: string
  templates: string
  key: string | null
  fake: boolean
  fakeDelayMs: number
  notesFile: string
  ankiUrl?: string
}

const offlineAnki = memoryAnki()

function writingNotes(anki: MemoryAnki, file: string): MemoryAnki {
  const dump = () => writeFile(file, JSON.stringify(anki.notes))
  return {
    ...anki,
    addNote: async (note) => {
      const id = await anki.addNote(note)
      await dump()
      return id
    },
    updateNote: async (id, fields) => {
      await anki.updateNote(id, fields)
      await dump()
    },
    deleteNotes: async (ids) => {
      await anki.deleteNotes(ids)
      await dump()
    },
  }
}

export function engineFor({
  courses,
  templates,
  key,
  fake,
  fakeDelayMs,
  notesFile,
  ankiUrl,
}: EngineOptions): Engine {
  return createEngine({
    store: nodeStore(courses),
    anki: fake ? writingNotes(offlineAnki, notesFile) : ankiConnect(ankiUrl),
    templates: nodeTemplates(templates),
    pdf: pdfjsReader,
    model: fake ? offlineModel(fakeDelayMs) : openaiModel(undefined, { apiKey: key ?? undefined }),
    examModel: fake ? undefined : openaiModel('gpt-6.1-terra', { apiKey: key ?? undefined }),
    decisions: fake ? offlineDecisions(fakeDelayMs) : openaiDecisions({ apiKey: key ?? undefined }),
    now: Date.now,
  })
}
