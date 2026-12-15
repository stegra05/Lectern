import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { PDFDocument, PDFHexString, StandardFonts } from 'pdf-lib'
import { nodeTemplates } from '../src/adapters/node-templates.ts'

export const templates = nodeTemplates(join(import.meta.dirname, '../anki'))

const pdfCache = new Map<string, Promise<Uint8Array>>()

export async function makePdf(slides: string[][]): Promise<Uint8Array> {
  const key = JSON.stringify(slides)
  let pending = pdfCache.get(key)
  if (!pending) {
    pending = (async () => {
      const doc = await PDFDocument.create()
      const font = await doc.embedFont(StandardFonts.Helvetica)
      for (const lines of slides) {
        const page = doc.addPage([720, 405])
        lines.forEach((line, i) => page.drawText(line, { x: 40, y: 350 - i * 30, size: 18, font }))
      }
      return doc.save()
    })()
    pdfCache.set(key, pending)
  }
  return (await pending).slice()
}

export async function encryptedPdf(slides: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makePdf(slides))
  const bytes = (hex: string) => PDFHexString.of(hex.repeat(32))
  doc.context.trailerInfo.Encrypt = doc.context.obj({
    Filter: 'Standard',
    V: 1,
    R: 2,
    Length: 40,
    P: -4,
    O: bytes('0'),
    U: bytes('1'),
  })
  doc.context.trailerInfo.ID = doc.context.obj([bytes('a'), bytes('a')])
  return doc.save({ useObjectStreams: false })
}

export const truncatedPdf = async (slides: string[][]) =>
  (await makePdf(slides)).slice(0, (await makePdf(slides)).length / 2)

export async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lectern-engine-'))
  await mkdir(join(root, 'course', 'slides'), { recursive: true })
  return root
}

export const addSlides = async (root: string, file: string, slides: string[][]) =>
  writeFile(join(root, 'course', 'slides', file), await makePdf(slides))

export async function snapshot(dir: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>()
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    out.set(relative(dir, path), await readFile(path))
  }
  return out
}
