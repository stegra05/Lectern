import { z } from 'zod'
import type { AskModel } from './ask.ts'
import type { SlideImage } from './ports.ts'
import { TITLE_CHARS, type Grouping, type ReadFact } from './tree.ts'

export const SYSTEM =
  'You turn university lecture slides into study flashcards.\nYou only fill forms. A program checks every field against hard limits and builds the cards.\nUse only what the slides say, in the language of the slides.\nPlain text only: no HTML, no Markdown, no line breaks inside a field, no em-dashes.'

const MAP_RULES = [
  'Only what can be examined is a concept. Course organisation (dates, grading, agenda, syllabus, readings) is never one.',
  'Give each idea several angles as separate facts: definition, condition, consequence, example, contrast.',
  'A list fact is a named set the exam asks to recite; otherwise take each slide bullet as its own fact.',
  'A case fact names a company, person, or study and what it shows. Biography and trivia are not facts.',
]

export function slidesBlock(heading: string, slides: string[][], images: SlideImage[]): string {
  const pictured = new Set(images.map((image) => image.slide))
  return [
    heading,
    'Slides:',
    ...slides.map(
      (text, i) =>
        `[${i + 1}] ${text.join(' / ')}${pictured.has(i + 1) ? ' (see the picture of this slide)' : ''}`,
    ),
  ].join('\n')
}

const SlideSchema = z.object({
  facts: z.array(
    z.object({ concept: z.string(), text: z.string(), items: z.number(), worth: z.number() }),
  ),
})

export function slidePrompt(slide: number, lines: string[]): string {
  return [
    `Read slide ${slide} of this lecture. Its picture is above.`,
    lines.length > 0 ? `Its text: ${lines.join(' / ')}` : 'It has no text.',
    '',
    `List every fact slide ${slide} states or shows that an exam could ask about.`,
    '- concept: what the fact is about (at most 6 words).',
    '- text: one self-contained sentence naming its concept and any author/model.',
    '- items: how many items the fact lists when it is a list to recite, otherwise 0.',
    '- worth: exam importance from 1 (minor detail) to 3 (core testable principle).',
    `Only what slide ${slide} states or shows. A non-teaching slide gets [].`,
    ...MAP_RULES.map((r) => `- ${r}`),
  ].join('\n')
}

export async function askSlide(
  ask: AskModel,
  context: string,
  slide: { number: number; lines: string[]; image: SlideImage },
): Promise<ReadFact[]> {
  const reply = await ask(
    {
      task: 'read',
      system: SYSTEM,
      context,
      images: [],
      shown: [slide.image],
      prompt: slidePrompt(slide.number, slide.lines),
      effort: 'low',
    },
    SlideSchema,
  )
  return reply.facts.map((fact) => ({ ...fact, slide: slide.number }))
}

const GroupSchema = z.object({
  title: z.string(),
  topics: z.array(
    z.object({
      name: z.string(),
      concepts: z.array(z.object({ name: z.string(), facts: z.array(z.string()) })),
    }),
  ),
  repeats: z.array(z.string()),
})

export const factId = (i: number) => `F${i + 1}`

export function groupPrompt(facts: ReadFact[], vocabulary: string[]): string {
  return [
    'Facts read from this lecture:',
    ...facts.map((fact, i) => `${factId(i)} (slide ${fact.slide}) ${fact.concept}: ${fact.text}`),
    '',
    'Sort them into a lecture map:',
    `- title: at most ${TITLE_CHARS} chars, without lecture number.`,
    '- topics: parts of the lecture in order, each with concepts (<= 6 words) and fact ids.',
    '- repeats: ids of duplicate facts (keep the fullest one in its concept).',
    '- Every id appears exactly once.',
    ...MAP_RULES.map((r) => `- ${r}`),
    vocabulary.length > 0
      ? `\nReuse existing course concept names verbatim when applicable: ${vocabulary.join('; ')}.`
      : '',
  ].join('\n')
}

export function askGroups(
  ask: AskModel,
  lecture: { context: string; images: SlideImage[] },
  facts: ReadFact[],
  vocabulary: string[],
): Promise<Grouping> {
  return ask(
    {
      task: 'map',
      system: SYSTEM,
      ...lecture,
      prompt: groupPrompt(facts, vocabulary),
      effort: 'medium',
      fast: true,
    },
    GroupSchema,
  )
}
