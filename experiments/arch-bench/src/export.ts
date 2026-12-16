/** Exports standardized run folders directly compatible with `packages/engine/eval/bench.ts`. */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { two } from '../../../packages/engine/src/cards/model.ts'
import type { ArchResult, PreppedCourse } from './types.ts'

export async function exportRun(
  outDir: string,
  result: ArchResult,
  course: PreppedCourse,
): Promise<void> {
  await mkdir(outDir, { recursive: true })
  await mkdir(join(outDir, 'artifacts'), { recursive: true })

  // Format expected by bench.ts: [{ id, role, slide, lecture, concept, question, answer, ... }]
  await writeFile(join(outDir, 'cards.json'), `${JSON.stringify(result.cards, null, 1)}\n`)
  await writeFile(
    join(outDir, 'cards.txt'),
    `${result.cards.map((c) => `${c.id} | ${c.question} | ${c.answer}`).join('\n')}\n`,
  )

  const slideLines: string[] = []
  for (const lec of course.lectures) {
    const title = result.lectureTitles[lec.number] ?? lec.titleHint
    slideLines.push(`## Lecture ${two(lec.number)}: ${title}`)
    for (const s of lec.slides) {
      slideLines.push(`[${two(lec.number)}.${s.slide}] ${s.text}`)
    }
  }
  await writeFile(join(outDir, 'slides.txt'), `${slideLines.join('\n')}\n`)

  const meta = {
    arch: result.arch,
    config: result.config,
    course: result.courseId,
    goal: result.goal,
    cards: result.cards.length,
    dropped: result.dropped.length,
    effort: result.effort,
    ...(result.notes ? { notes: result.notes } : {}),
  }
  await writeFile(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 1)}\n`)
  await writeFile(join(outDir, 'dropped.json'), `${JSON.stringify(result.dropped, null, 1)}\n`)

  for (const [name, value] of Object.entries(result.artifacts)) {
    await writeFile(
      join(outDir, 'artifacts', `${name}.json`),
      `${JSON.stringify(value, null, 1)}\n`,
    )
  }
}
