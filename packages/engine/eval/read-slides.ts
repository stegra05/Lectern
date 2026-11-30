#!/usr/bin/env node
/** Paid slide-by-slide reading eval: estimates cost and writes slide-facts.json + facts.txt. */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { openaiDecisions, openaiModel } from '../src/adapters/openai.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { createAsk, type Meter } from '../src/ask.ts'
import { two } from '../src/cards/model.ts'
import { estimate, LOW_TEXT_CHARS } from '../src/cost.ts'
import { inCourseOrder } from '../src/course.ts'
import { askSlide, slidesBlock } from '../src/mapper.ts'
import type { Ports } from '../src/ports.ts'
import { CONCEPT } from '../src/presets.ts'
import { slideText } from '../src/slides.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { cap: { type: 'string' }, parallel: { type: 'string' }, yes: { type: 'boolean' } },
})
const [course, out] = positionals.map((p) => resolve(p))
if (!course || !out) {
  console.error('Usage: read-slides <course folder> <eval folder> [--cap dollars] [--yes]')
  process.exit(2)
}

const meter: Meter = {
  calls: 0,
  decisions: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
}
const model = openaiModel()
const cap = Number(values.cap ?? 0.25)
const { model: ask } = createAsk({ model, decisions: openaiDecisions() } as Ports, meter, cap)
const files = inCourseOrder(
  (await readdir(join(course, 'slides'))).filter((f) => f.endsWith('.pdf')),
)

const sizes = []
for (const file of files) {
  const text = await slideText(
    pdfjsReader,
    new Uint8Array(await readFile(join(course, 'slides', file))),
  )
  sizes.push({
    chars: text.flat().join(' ').length,
    slides: text.length,
    images: text.filter((lines) => lines.join(' ').length < LOW_TEXT_CHARS).length,
  })
}
const slides = sizes.reduce((sum, s) => sum + s.slides, 0)
const { costUsd } = estimate(sizes, 'good', { model: model.price, decisions: { input: 0 } })
console.log(
  `${slides} slides in ${files.length} lectures: ${slides} paid calls. A whole build of this course is estimated at ${costUsd.toFixed(2)} dollars; reading alone costs less. Cap: ${cap.toFixed(2)} dollars.`,
)
if (!values.yes) {
  console.log('Nothing was called. Run it again with --yes to read the slides.')
  process.exit(0)
}

const facts: { id: string; lecture: number; slide: number; concept: string; text: string }[] = []
const started = Date.now()
for (const [l, file] of files.entries()) {
  const bytes = new Uint8Array(await readFile(join(course, 'slides', file)))
  const text = await slideText(pdfjsReader, bytes)
  const images = await pdfjsReader.renderSlides(
    bytes,
    text.map((_, i) => i + 1),
  )
  const context = slidesBlock(`Lecture file: ${file}`, text, [])
  const perSlide: Awaited<ReturnType<typeof askSlide>>[] = []
  const read = async (i: number) => {
    perSlide[i] = await askSlide(
      ask,
      context,
      { number: i + 1, lines: text[i]!, image: images[i]! },
      CONCEPT.mapRules,
    )
  }
  await read(0)
  let next = 1
  await Promise.all(
    Array.from({ length: Number(values.parallel ?? 6) }, async () => {
      while (next < text.length) await read(next++)
    }),
  )
  perSlide.forEach((list, i) =>
    list.forEach((fact, n) =>
      facts.push({
        id: `S${two(l + 1)}.${i + 1}-${n + 1}`,
        lecture: l + 1,
        slide: i + 1,
        concept: fact.concept,
        text: fact.text,
      }),
    ),
  )
  console.log(
    `${file}: ${text.length} slides, ${perSlide.flat().length} facts, ${meter.costUsd.toFixed(3)} dollars so far`,
  )
}
await mkdir(out, { recursive: true })
await writeFile(join(out, 'slide-facts.json'), `${JSON.stringify(facts, null, 1)}\n`)
await writeFile(
  join(out, 'facts.txt'),
  `${facts.map((f) => `${f.id} | ${f.concept} | ${f.text}`).join('\n')}\n`,
)
console.log(
  JSON.stringify({
    facts: facts.length,
    ...meter,
    seconds: Math.round((Date.now() - started) / 1000),
  }),
)
