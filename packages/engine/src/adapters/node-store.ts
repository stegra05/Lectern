import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import type { Store } from '../ports.ts'

const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
const PART = '.part'

async function writeWhole(full: string, data: string | Uint8Array) {
  await mkdir(dirname(full), { recursive: true })
  const part = `${full}.${randomUUID()}${PART}`
  try {
    await writeFile(part, data, { flush: true })
    await rename(part, full)
  } catch (error) {
    await rm(part, { force: true })
    throw error
  }
}

export function nodeStore(root: string): Store {
  const base = resolve(root)
  const at = (path: string) => {
    const full = resolve(base, path)
    if (full !== base && !full.startsWith(base + sep))
      throw new Error(`Path outside the course library: ${path}`)
    return full
  }
  return {
    read: async (path) => {
      try {
        return await readFile(at(path), 'utf8')
      } catch (error) {
        if (missing(error)) return null
        throw error
      }
    },
    readBytes: async (path) => new Uint8Array(await readFile(at(path))),
    write: (path, text) => writeWhole(at(path), text),
    writeBytes: (path, data) => writeWhole(at(path), data),
    move: async (from, to) => {
      await mkdir(dirname(at(to)), { recursive: true })
      await rename(at(from), at(to))
    },
    remove: async (path) => {
      const full = at(path)
      if (full === base) throw new Error('The course library itself cannot be deleted.')
      await rm(full, { recursive: true })
    },
    list: async (dir) => {
      try {
        return (await readdir(at(dir))).filter((name) => !name.endsWith(PART))
      } catch (error) {
        if (missing(error)) return []
        throw error
      }
    },
  }
}
