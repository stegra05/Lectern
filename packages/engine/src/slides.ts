/** Extracts slide text and strips repeated headers and footers. */

import type { PdfPort } from './ports.ts'

const REPEATED_SHARE = 0.5
const MIN_SLIDES = 3
const shape = (line: string) => line.replace(/\d+/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

export function withoutFurniture(slides: string[][]): string[][] {
  if (slides.length < MIN_SLIDES) return slides
  const count = new Map<string, number>()
  for (const lines of slides) {
    for (const s of new Set(lines.map(shape))) count.set(s, (count.get(s) ?? 0) + 1)
  }
  const least = Math.max(MIN_SLIDES, slides.length * REPEATED_SHARE)
  const repeated = (line: string) => (count.get(shape(line)) ?? 0) >= least
  return slides.map((lines) =>
    lines.filter((line, i) => {
      if (shape(line) === '') return !(repeated(line) && (i === 0 || i === lines.length - 1))
      return !repeated(line)
    }),
  )
}

export const slideText = async (pdf: PdfPort, data: Uint8Array): Promise<string[][]> =>
  withoutFurniture(await pdf.readSlides(data))
