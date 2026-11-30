import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { memoryAnki } from '../src/adapters/memory-anki.ts'
import { nodeStore } from '../src/adapters/node-store.ts'
import { offlineModel } from '../src/adapters/offline.ts'
import { pdfjsReader } from '../src/adapters/pdfjs.ts'
import { createEngine, type Event } from '../src/api.ts'
import { makePdf, templates, tempRoot } from './harness.ts'

const exec = promisify(execFile)

describe('engine boundary & CLI', () => {
  it('emits failed on unknown commands and refuses concurrent edits during a build', async () => {
    const store = nodeStore(await tempRoot())
    const engine = createEngine({
      store,
      pdf: pdfjsReader,
      model: offlineModel(30),
      anki: memoryAnki(),
      templates,
      now: Date.now,
    })
    const bad: Event[] = []
    await engine.run({ type: 'nope' }, (e) => bad.push(e))
    expect(bad[0]?.type).toBe('failed')

    await engine.run({ type: 'create', name: 'ser' }, () => {})
    await engine.run(
      {
        type: 'add',
        course: 'ser',
        files: [{ name: '01.pdf', data: await makePdf([['T'], ['C', 'Fact one.']]) }],
      },
      () => {},
    )
    const buildEvents: Event[] = []
    const running = engine.run({ type: 'build', course: 'ser' }, (e) => buildEvents.push(e))
    const blocked: Event[] = []
    await engine.run({ type: 'goal', course: 'ser', goal: 'top' }, (e) => blocked.push(e))
    await running
    expect(blocked[0]?.type).toBe('failed')
    expect(buildEvents.some((e) => e.type === 'built')).toBe(true)
  })

  it('runs estimate, build, and send via the CLI under LECTERN_FAKE=1', async () => {
    const dir = join(await tempRoot(), 'cli-course')
    await mkdir(join(dir, 'slides'), { recursive: true })
    await writeFile(
      join(dir, 'slides', '01_Intro.pdf'),
      await makePdf([['Intro'], ['Concept', 'One important point to learn here.']]),
    )
    const cli = join(import.meta.dirname, '../src/cli.ts')
    const env = { ...process.env, LECTERN_FAKE: '1' }
    const est = await exec('node', [cli, 'estimate', dir], { env })
    expect((JSON.parse(est.stdout.trim()) as Event).type).toBe('estimate')

    const bld = await exec('node', [cli, 'build', dir], { env })
    const lines = bld.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Event)
    expect(lines.some((e) => e.type === 'built')).toBe(true)

    const snd = await exec('node', [cli, 'send', dir], { env })
    const sndLines = snd.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Event)
    expect(sndLines.some((e) => e.type === 'sent')).toBe(true)
  })
})
