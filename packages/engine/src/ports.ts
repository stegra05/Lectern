/** External ports injected into the engine (store, PDF, models, Anki, templates, clock). */

export type Task = 'read' | 'map' | 'fill' | 'repair' | 'split'

export interface SlideImage {
  slide: number
  png: string
}

export interface ModelRequest {
  task: Task
  system: string
  context: string
  images: SlideImage[]
  shown?: SlideImage[]
  prompt: string
  schema: Record<string, unknown>
  effort: 'low' | 'medium'
  onUsage: (usage: Usage) => void
  fast?: boolean
}

export interface Usage {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  costUsd: number
}

export interface ModelPort {
  readonly model: string
  readonly price: { input: number; cachedInput: number; output: number; fast: number }
  complete(request: ModelRequest): Promise<unknown>
}

export interface Level {
  label: string
  description: string
}

export type Question =
  | { type: 'predicate'; statement: string }
  | {
      type: 'choice'
      ask: string
      choices: readonly string[]
      descriptions?: Readonly<Record<string, string>>
    }
  | { type: 'score'; ask: string; levels: readonly Level[] }

export type Answer =
  | { type: 'predicate'; probability: number }
  | { type: 'choice'; choice: string; probability: number }
  | { type: 'score'; score: number }
  | { type: 'refusal' }

export const MAX_DECISION_IMAGES = 128

export interface DecisionRequest {
  context: string
  images: SlideImage[]
  questions: Question[]
  onUsage: (usage: Usage) => void
}

export interface DecisionsPort {
  readonly model: string
  readonly price: { input: number }
  decide(request: DecisionRequest): Promise<Answer[]>
}

export interface PdfPort {
  readSlides(data: Uint8Array): Promise<string[][]>
  renderSlides(data: Uint8Array, slides: number[]): Promise<SlideImage[]>
}

export interface Store {
  read(path: string): Promise<string | null>
  readBytes(path: string): Promise<Uint8Array>
  write(path: string, text: string): Promise<void>
  list(dir: string): Promise<string[]>
  writeBytes(path: string, data: Uint8Array): Promise<void>
  move(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
}

export interface NoteType {
  name: string
  cloze: boolean
  fields: readonly string[]
  css: string
  template: { name: string; front: string; back: string }
}

export interface Note {
  deck: string
  noteType: string
  fields: Record<string, string>
  tags: string[]
}

export interface AnkiPort {
  noteTypes(): Promise<string[]>
  styling(noteType: string): Promise<string>
  createNoteType(type: NoteType): Promise<void>
  restyle(type: Pick<NoteType, 'name' | 'css' | 'template'>): Promise<void>
  deckNames(): Promise<string[]>
  createDeck(name: string): Promise<void>
  storeMedia(name: string, data: string): Promise<void>
  addNote(note: Note): Promise<number>
  updateNote(id: number, fields: Record<string, string>): Promise<void>
  deleteNotes(ids: number[]): Promise<void>
  existingNotes(ids: number[]): Promise<number[]>
  taggedNotes(tag: string): Promise<number[]>
}

export interface TemplateFiles {
  templates: { front: string; back: string; clozeFront: string; clozeBack: string }
  css: string
}

export interface TemplatesPort {
  load(): Promise<TemplateFiles>
}

export interface Ports {
  store: Store
  pdf: PdfPort
  model: ModelPort
  examModel?: ModelPort
  decisions: DecisionsPort
  anki: AnkiPort
  templates: TemplatesPort
  now: () => number
}
