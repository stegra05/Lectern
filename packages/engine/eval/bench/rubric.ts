/** Validates per-paper rubric JSON files and assembles them into a held-out Rubric. */

import { z } from 'zod'
import type { Point, Rubric } from './score.ts'

export const PaperSchema = z.object({
  paper: z.string().min(1),
  total: z.number().positive(),
  choices: z.array(
    z.object({ questions: z.array(z.string()).min(2), pick: z.number().int().positive() }),
  ),
  questions: z.array(
    z.object({
      number: z.string().min(1),
      asks: z.string().min(1),
      marks: z.number().positive(),
      points: z
        .array(
          z.object({
            knows: z.string().min(1),
            marks: z.number().positive(),
            kind: z.enum(['recall', 'apply']),
            basis: z.enum(['solution', 'slides', 'notes', 'own']),
          }),
        )
        .min(1),
    }),
  ),
})
export type Paper = z.infer<typeof PaperSchema>

const differ = (a: number, b: number) => Math.abs(a - b) > 1e-9

export function assemble(course: string, papers: Paper[]): Rubric {
  const points: Point[] = []
  const names = papers.map((p) => p.paper)
  const twice = names.find((name, i) => names.indexOf(name) !== i)
  if (twice) throw new Error(`Two paper files are named ${twice}.`)
  for (const { paper, total, choices, questions } of papers) {
    const marksOf = new Map(questions.map((q) => [q.number, q.marks]))
    if (marksOf.size !== questions.length)
      throw new Error(`${paper}: two questions carry the same number.`)
    const choiceOf = new Map<string, { name: string; pick: number }>()
    let marks = 0
    choices.forEach((choice, i) => {
      if (choice.pick >= choice.questions.length) {
        throw new Error(`${paper}: choice ${i + 1} picks all of its questions or more.`)
      }
      const each = choice.questions.map((number) => {
        if (!marksOf.has(number)) throw new Error(`${paper}: a choice names question ${number}.`)
        if (choiceOf.has(number)) throw new Error(`${paper}: question ${number} is in two choices.`)
        choiceOf.set(number, { name: `choice ${i + 1}`, pick: choice.pick })
        return marksOf.get(number)!
      })
      if (new Set(each).size > 1)
        throw new Error(`${paper}: the questions of choice ${i + 1} carry different marks.`)
      marks += choice.pick * each[0]!
    })
    for (const q of questions) if (!choiceOf.has(q.number)) marks += q.marks
    if (differ(marks, total))
      throw new Error(`${paper}: its questions carry ${marks} marks, the paper ${total}.`)
    for (const q of questions) {
      const earned = q.points.reduce((sum, p) => sum + p.marks, 0)
      if (earned < q.marks && differ(earned, q.marks)) {
        throw new Error(
          `${paper}, question ${q.number}: its points earn ${earned} of ${q.marks} marks.`,
        )
      }
      const choice = choiceOf.get(q.number)
      q.points.forEach((point, i) =>
        points.push({
          id: `${paper}/${q.number}/${i + 1}`,
          paper,
          question: q.number,
          asks: q.asks,
          questionMarks: q.marks,
          choice: choice?.name ?? null,
          pick: choice?.pick ?? null,
          ...point,
        }),
      )
    }
  }
  return { course, papers: names, points }
}
