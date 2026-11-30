#!/usr/bin/env node
/** Threshold calibration eval for `src/sort.ts` on labelled course folders. */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { openaiDecisions } from '../src/adapters/openai.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import {
  askKind,
  entersCourse,
  FILE_KINDS,
  type FileKind,
  kindFromName,
  sortInput,
} from '../src/sort.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { yes: { type: 'boolean' } },
})
const [labelled, out] = positionals
if (!labelled || !out) {
  console.error('Usage: sort-files <labelled folder> <eval folder> [--yes]')
  process.exit(2)
}

type Label = FileKind | 'junk'
const LABELS: readonly Label[] = [...FILE_KINDS, 'junk']
const shelf = (kind: Label | null) => (kind === 'slides' || kind === 'exam' ? kind : 'out')

const files: { label: Label; path: string; bytes: Uint8Array; pages: string[][] }[] = []
for (const label of await readdir(resolve(labelled))) {
  if (!(LABELS as readonly string[]).includes(label)) continue
  const dir = join(resolve(labelled), label)
  const names = (await readdir(dir, { recursive: true })).filter((n) => /\.pdf$/i.test(n))
  for (const name of names.sort()) {
    const bytes = new Uint8Array(await readFile(join(dir, name)))
    const pages = await pdfjsReader.readSlides(bytes).catch(() => null)
    if (pages?.length)
      files.push({ label: label as Label, path: name.split(sep).join('/'), bytes, pages })
  }
}
if (files.length === 0) {
  console.error(`No PDFs in subfolders named ${LABELS.join(', ')}.`)
  process.exit(2)
}

const named = files.map((f) => ({ ...f, named: kindFromName(f.path) }))
const keptOut = named.filter((f) => f.named && !entersCourse(f.named))
const asked = named.filter((f) => !(f.named && !entersCourse(f.named)))

const decisions = openaiDecisions()
const tokens = asked.reduce(
  (sum, f) =>
    sum + sortInput(f.path, f.pages).length / 4 + 300 + (f.pages.flat().length ? 0 : 1500),
  0,
)
const counts = (of: { label: Label }[]) =>
  LABELS.map((l) => `${of.filter((f) => f.label === l).length} ${l}`)
    .filter((c) => !c.startsWith('0 '))
    .join(', ')
console.log(`${files.length} files (${counts(files)}).`)
console.log(`${keptOut.length} kept out by their name, not sent (${counts(keptOut)}).`)
console.log(
  `${asked.length} for the model (${counts(asked)}): ${asked.length} decision requests, about ${((tokens * decisions.price.input) / 1e6).toFixed(3)} dollars.`,
)
if (!values.yes) {
  console.log('Nothing was called. Run it again with --yes to sort the files.')
  process.exit(0)
}

let costUsd = 0
const results: {
  label: Label
  file: string
  by: 'name' | 'model'
  kind: FileKind | null
  probability: number | null
}[] = keptOut.map((f) => ({
  label: f.label,
  file: f.path,
  by: 'name',
  kind: f.named,
  probability: null,
}))
for (const file of asked) {
  const answer = await askKind({ decisions, pdf: pdfjsReader }, file, (u) => {
    costUsd += u.costUsd
  })
  const choice = answer?.type === 'choice' ? answer : null
  results.push({
    label: file.label,
    file: file.path,
    by: 'model',
    kind: FILE_KINDS.find((k) => k === choice?.choice) ?? null,
    probability: choice?.probability ?? 0,
  })
}
await mkdir(resolve(out), { recursive: true })
await writeFile(join(resolve(out), 'sort.json'), `${JSON.stringify(results, null, 2)}\n`)

console.log(`Spent ${costUsd.toFixed(4)} dollars.`)
const lostByName = keptOut.filter((f) => shelf(f.label) !== 'out')
console.log(
  `Kept out by name: ${keptOut.length}, of them ${lostByName.length} lectures or exams${lostByName.length ? `: ${lostByName.map((f) => f.path).join(', ')}` : ''}.`,
)
const judged = results.filter((r) => r.by === 'model')
console.log(`Read by the model: ${judged.length}.`)
console.log('threshold  right shelf  lectures lost  exams lost  let in')
for (const threshold of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
  let right = 0
  let lecturesLost = 0
  let examsLost = 0
  let letIn = 0
  for (const { label, kind, probability } of judged) {
    const got = shelf((probability ?? 0) >= threshold ? kind : null)
    const want = shelf(label)
    if (got === want) right++
    else if (want === 'slides') lecturesLost++
    else if (want === 'exam') examsLost++
    if (want === 'out' && got !== 'out') letIn++
  }
  console.log(
    `${threshold.toFixed(1).padStart(9)}  ${`${right}/${judged.length}`.padStart(11)}  ${String(lecturesLost).padStart(13)}  ${String(examsLost).padStart(10)}  ${String(letIn).padStart(6)}`,
  )
}
