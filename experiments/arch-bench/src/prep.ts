/** Shared PDF extraction and PNG disk cache for standalone architecture benchmarks. */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pdfjsReader } from '../../../packages/engine/src/adapters/pdfjs.ts'
import { LOW_TEXT_CHARS } from '../../../packages/engine/src/cost.ts'
import { slideText } from '../../../packages/engine/src/slides.ts'
import { MAIN_EVAL_ROOT } from './llm.ts'
import type { ExamPageAsset, PreppedCourse, PreppedExam, PreppedLecture, SlideAsset } from './types.ts'

const CACHE_ROOT = join(MAIN_EVAL_ROOT, 'cache')

const EXAM_VISUAL_HINT =
  /\b(?:abb\.|abbildung|figure|fig\.|diagram|diagramm|schema|tabelle|table|graph|b-baum|b-tree|e\/r|er-modell|er-diagramm|historie|schedule|skizz|zeichn|gegeben sei|folgende[ns]?|tree|chart|canvas)\b/i

export interface CourseSourceSpec {
  id: string
  language: 'en' | 'de'
  slidesDir: string
  slideFiles: { number: number; file: string; titleHint: string }[]
  examsDir: string
  examFiles: string[]
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function prepCourse(spec: CourseSourceSpec): Promise<PreppedCourse> {
  const dir = join(CACHE_ROOT, spec.id)
  const manifestPath = join(dir, 'manifest.json')
  if (await exists(manifestPath)) {
    return JSON.parse(await readFile(manifestPath, 'utf8')) as PreppedCourse
  }

  await mkdir(join(dir, 'slides'), { recursive: true })
  await mkdir(join(dir, 'exams'), { recursive: true })

  const lectures: PreppedLecture[] = []
  for (const item of spec.slideFiles) {
    const pdfPath = join(spec.slidesDir, item.file)
    const bytes = new Uint8Array(await readFile(pdfPath))
    const pages = await slideText(pdfjsReader, bytes)
    const slideNumbers = pages.map((_, idx) => idx + 1)
    const rendered = await pdfjsReader.renderSlides(bytes, slideNumbers)
    const lecDir = join(dir, 'slides', String(item.number).padStart(2, '0'))
    await mkdir(lecDir, { recursive: true })
    const slides: SlideAsset[] = []
    for (let i = 0; i < pages.length; i++) {
      const slideNum = i + 1
      const lines = pages[i]!
      const text = lines.join(' / ')
      const pngPath = join(lecDir, `s${String(slideNum).padStart(3, '0')}.png`)
      const img = rendered[i]!
      await writeFile(pngPath, Buffer.from(img.png, 'base64'))
      slides.push({
        slide: slideNum,
        lines,
        text,
        lowText: lines.join(' ').length < LOW_TEXT_CHARS,
        pngPath,
      })
    }
    lectures.push({
      number: item.number,
      file: item.file,
      titleHint: item.titleHint,
      slides,
    })
  }

  const exams: PreppedExam[] = []
  for (const [eIdx, file] of spec.examFiles.entries()) {
    const pdfPath = join(spec.examsDir, file)
    const bytes = new Uint8Array(await readFile(pdfPath))
    const rawPages = await pdfjsReader.readSlides(bytes)
    const visualPages: number[] = []
    for (let i = 0; i < rawPages.length; i++) {
      const joined = rawPages[i]!.join(' ')
      const isEmptyPage = /seite leer|blank page/i.test(joined) && joined.length < 250
      if (isEmptyPage) continue
      if (i > 0 && (joined.length < 350 || EXAM_VISUAL_HINT.test(joined))) {
        visualPages.push(i + 1)
      }
    }
    const rendered = visualPages.length
      ? await pdfjsReader.renderSlides(bytes, visualPages)
      : []
    const byPage = new Map(rendered.map((r) => [r.slide, r.png]))
    const examDir = join(dir, 'exams', String(eIdx + 1).padStart(2, '0'))
    await mkdir(examDir, { recursive: true })

    const pages: ExamPageAsset[] = []
    for (let i = 0; i < rawPages.length; i++) {
      const pageNum = i + 1
      const lines = rawPages[i]!
      const png = byPage.get(pageNum)
      let pngPath: string | null = null
      if (png) {
        pngPath = join(examDir, `p${String(pageNum).padStart(3, '0')}.png`)
        await writeFile(pngPath, Buffer.from(png, 'base64'))
      }
      pages.push({
        page: pageNum,
        lines,
        text: lines.join(' / '),
        hasVisual: pngPath !== null,
        pngPath,
      })
    }
    exams.push({
      file,
      name: basename(file).replace(/\.pdf$/i, ''),
      pages,
    })
  }

  const prepped: PreppedCourse = {
    id: spec.id,
    language: spec.language,
    lectures,
    exams,
    totalSlides: lectures.reduce((sum, l) => sum + l.slides.length, 0),
  }
  await writeFile(manifestPath, `${JSON.stringify(prepped, null, 2)}\n`)
  return prepped
}

export async function readPngBase64(pngPath: string): Promise<string> {
  const buf = await readFile(pngPath)
  return buf.toString('base64')
}
