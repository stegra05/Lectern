import { writeFile } from 'node:fs/promises'
import { createEngine, type Engine } from '@lectern/engine'
import { ankiConnect } from '@lectern/engine/adapters/ankiconnect'
import { memoryAnki, type MemoryAnki } from '@lectern/engine/adapters/memory-anki'
import { nodeStore } from '@lectern/engine/adapters/node-store'
import { nodeTemplates } from '@lectern/engine/adapters/node-templates'
import { offlineModel } from '@lectern/engine/adapters/offline'
import { openaiModel } from '@lectern/engine/adapters/openai'
import { pdfjsReader } from '@lectern/engine/adapters/pdfjs'

export interface EngineOptions {
  courses: string
  templates: string
  key: string | null
  fake: boolean
  fakeDelayMs: number
  notesFile: string
}

const offlineAnki = memoryAnki()

function writingNotes(anki: MemoryAnki, file: string): MemoryAnki {
  const write = () => writeFile(file, JSON.stringify(anki.notes))
  return {
    ...anki,
    addNote: async (note) => {
      const id = await anki.addNote(note)
      await write()
      return id
    },
    updateNote: async (id, fields) => {
      await anki.updateNote(id, fields)
      await write()
    },
    deleteNotes: async (ids) => {
      await anki.deleteNotes(ids)
      await write()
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
}: EngineOptions): Engine {
  return createEngine({
    store: nodeStore(courses),
    anki: fake ? writingNotes(offlineAnki, notesFile) : ankiConnect(),
    templates: nodeTemplates(templates),
    pdf: pdfjsReader,
    model: fake ? offlineModel(fakeDelayMs) : openaiModel(undefined, { apiKey: key ?? undefined }),
    now: Date.now,
  })
}
