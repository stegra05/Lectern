import { ankiNotOpen, EngineError } from '../errors.ts'
import type { AnkiPort } from '../ports.ts'

const TIMEOUT_MS = 30_000

export function ankiConnect(url = 'http://127.0.0.1:8765'): AnkiPort {
  async function call<T>(action: string, params?: Record<string, unknown>): Promise<T> {
    let reply: { result: T; error: string | null }
    try {
      const response = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({ action, version: 6, ...(params ? { params } : {}) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      reply = (await response.json()) as typeof reply
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new EngineError(
          'Anki did not answer.',
          'Close any open window or dialog in Anki, then try again.',
        )
      }
      throw ankiNotOpen()
    }
    if (reply.error !== null) {
      throw new EngineError(
        `Anki could not finish a step: ${reply.error.replace(/\.$/, '')}.`,
        'Check Anki for a message, then try again.',
      )
    }
    return reply.result
  }

  return {
    noteTypes: () => call('modelNames'),
    styling: async (noteType) =>
      (await call<{ css: string }>('modelStyling', { modelName: noteType })).css,
    createNoteType: ({ name, cloze, fields, css, template }) =>
      call('createModel', {
        modelName: name,
        inOrderFields: fields,
        css,
        isCloze: cloze,
        cardTemplates: [{ Name: template.name, Front: template.front, Back: template.back }],
      }),
    async restyle({ name, css, template }) {
      await call('updateModelTemplates', {
        model: {
          name,
          templates: { [template.name]: { Front: template.front, Back: template.back } },
        },
      })
      await call('updateModelStyling', { model: { name, css } })
    },
    deckNames: () => call('deckNames'),
    createDeck: (deck) => call('createDeck', { deck }),
    storeMedia: (filename, data) => call('storeMediaFile', { filename, data }),
    updateNote: (id, fields) => call('updateNoteFields', { note: { id, fields } }),
    deleteNotes: (notes) => call('deleteNotes', { notes }),
    existingNotes: async (ids) =>
      ids.length === 0 ? [] : call('findNotes', { query: `nid:${ids.join(',')}` }),
    taggedNotes: (tag) => call('findNotes', { query: `tag:${tag}` }),
    addNote: ({ deck, noteType, fields, tags }) =>
      call('addNote', {
        note: {
          deckName: deck,
          modelName: noteType,
          fields,
          tags,
          options: { allowDuplicate: true },
        },
      }),
  }
}
