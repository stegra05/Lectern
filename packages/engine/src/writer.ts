import { z } from 'zod'
import type { AskModel } from './ask.ts'
import { CARD_KINDS, type CardKind, type Slots } from './cards/model.ts'
import { LIMITS } from './cards/validate.ts'
import type { Concept, Fact } from './course.ts'
import { SYSTEM } from './mapper.ts'
import type { SlideImage } from './ports.ts'

export interface CardJob {
  context: string
  images: SlideImage[]
  concept: Concept
  fact: Fact
  kind: CardKind
}

export const CARDS_PER_CALL = 3

export interface Writer {
  fill(jobs: CardJob[]): Promise<Slots[]>
  repair(job: CardJob, rejected: Slots, problems: string[]): Promise<Slots>
}

const RULES = [
  'Lead with the answer: the key term comes first, marked as ==term==. Never restate the question.',
  'One fact per answer, ~12 words. Add a context prefix when it rules out a rival framework.',
  'Never a yes/no or either/or question. Ask what, which, why, or how.',
  'Examples, mechanisms, or sources go to extra. Reword sentences; keep key terms verbatim, in the slide language.',
]
const EXAMPLES = {
  qa: {
    front: 'Sarasvathy: what is causation?',
    back: 'Start from a ==given goal== and select the means to reach it.',
    extra: '',
  },
  cloze: {
    front:
      'Market development can target a new {{c1::geographical}} market, a new {{c2::demographic}} market, or a new {{c3::product use}}.',
    extra: '',
  },
}

const CardSchema = z.object({
  kind: z.enum(CARD_KINDS),
  front: z
    .string()
    .describe(
      `For qa: question <= ${LIMITS.frontWords} words, never yes/no. For cloze: sentence <= ${LIMITS.clozeWords} words with 1..${LIMITS.deletions} {{c1::item}} gaps.`,
    ),
  back: z
    .string()
    .describe(`For qa: answer <= ${LIMITS.answerWords} words with ==term==. Empty for cloze.`),
  extra: z.string().describe(`Optional context <= ${LIMITS.extraWords} words, or empty.`),
  code: z.string().describe(`Code listing from slide <= ${LIMITS.codeLines} lines, else empty.`),
  showSlide: z.boolean().describe('True only when recalling a slide diagram or framework.'),
})

const LABELS = Array.from({ length: CARDS_PER_CALL }, (_, i) => String(i + 1)) as [
  string,
  ...string[],
]
const BatchSchema = z.object({ cards: z.array(CardSchema.extend({ card: z.enum(LABELS) })) })

const toSlots = (v: z.infer<typeof CardSchema>): Slots => ({
  kind: v.kind,
  front: v.front,
  back: v.kind === 'cloze' ? '' : v.back,
  extra: v.extra,
  ...(v.code.trim() ? { code: v.code.replace(/\s+$/, '') } : {}),
  ...(v.showSlide ? { showSlide: true } : {}),
})

export function createWriter(ask: AskModel): Writer {
  const brief = (job: CardJob) => [
    `Fact to test: ${job.fact.text} (slide ${job.fact.slide})`,
    `Card kind: ${job.kind}.`,
    `Example: ${JSON.stringify(EXAMPLES[job.kind])}`,
  ]
  const rules = ['Rules:', ...RULES.map((r) => `- ${r}`)]
  const req = (jobs: CardJob[], task: 'fill' | 'repair', prompt: string) => ({
    task,
    system: SYSTEM,
    context: jobs[0]!.context,
    images: [],
    shown: [...new Map(jobs.flatMap((j) => j.images).map((img) => [img.slide, img])).values()],
    prompt,
    effort: 'low' as const,
  })

  return {
    async fill(jobs) {
      const prompt = [
        jobs.length === 1
          ? 'Fill one flashcard form.'
          : `Fill one form for each of these ${jobs.length} flashcards, numbered 1..${jobs.length}.`,
        '',
        `Concept: ${jobs[0]!.concept.name}`,
        ...jobs.flatMap((job, i) => ['', `Card ${i + 1}`, ...brief(job)]),
        '',
        ...rules,
      ].join('\n')
      const reply = await ask(req(jobs, 'fill', prompt), BatchSchema)
      return Promise.all(
        jobs.map(async (job, i) => {
          const named = reply.cards.filter((c) => c.card === String(i + 1))
          if (named.length === 1) return toSlots(named[0]!)
          return jobs.length > 1
            ? (await this.fill([job]))[0]!
            : { kind: job.kind, front: '', back: '', extra: '' }
        }),
      )
    },
    async repair(job, rejected, problems) {
      const prompt = [
        'Checks rejected this card. Fill the form again fixing every problem.',
        JSON.stringify(rejected),
        'Problems:',
        ...problems.map((p) => `- ${p}`),
        '',
        `Concept: ${job.concept.name}`,
        ...brief(job),
        '',
        ...rules,
      ].join('\n')
      return toSlots(await ask(req([job], 'repair', prompt), CardSchema))
    },
  }
}
