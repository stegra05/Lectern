import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Card } from '../src/cards/model.ts'
import { cardFields } from '../src/cards/model.ts'
import { ROLES } from '../src/cards/roles.ts'

const ANKI_DIR = join(import.meta.dirname, '..', 'anki')

function templateFields(name: string): string[] {
  const html = readFileSync(join(ANKI_DIR, name), 'utf8')
  const names = new Set<string>()
  for (const match of html.matchAll(/\{\{([^}]+)\}\}/g)) {
    const raw = match[1]!
      .trim()
      .replace(/^[#^/]/, '')
      .replace(/^cloze:/, '')
    if (raw && raw !== 'FrontSide') names.add(raw)
  }
  return [...names]
}

const sampleCard = (slots: Card['slots']): Card => ({
  id: '01-test-definition-1',
  slots,
  lecture: { number: 1, title: 'Intro' },
  concept: { id: 'test', name: 'Test' },
  slide: 1,
  excerpt: 'Test excerpt',
})

describe('anki templates and Native stylesheet', () => {
  it('every template Mustache tag matches a real note field', () => {
    const qaKnown = new Set(
      Object.keys(
        cardFields(
          sampleCard({
            role: 'definition',
            front: 'What is X?',
            answers: [{ text: 'X is Y.', key: 'Y' }],
            labels: [],
            hidden: [],
            at: [],
            extra: '',
            code: '',
          }),
        ),
      ),
    )
    const clozeKnown = new Set(
      Object.keys(
        cardFields(
          sampleCard({
            role: 'cloze',
            front: 'A term is key.',
            answers: [],
            labels: [],
            hidden: ['term'],
            at: [2],
            extra: '',
            code: '',
          }),
        ),
      ),
    )

    for (const file of ['front.html', 'back.html']) {
      for (const field of templateFields(file)) {
        expect(qaKnown.has(field), `${file} references unknown QA field ${field}`).toBe(true)
      }
    }
    for (const file of ['cloze-front.html', 'cloze-back.html']) {
      for (const field of templateFields(file)) {
        expect(clozeKnown.has(field), `${file} references unknown Cloze field ${field}`).toBe(true)
      }
    }
    for (const file of ['front.html', 'back.html', 'cloze-front.html', 'cloze-back.html']) {
      const html = readFileSync(join(ANKI_DIR, file), 'utf8')
      expect(html).toContain(
        '{{^Asked}}{{#Part}}<div class="lc-tab">{{Part}}</div>{{/Part}}{{/Asked}}',
      )
    }
  })

  it('retains the ownership header, dark mode, and every card role layout in style-native.css', () => {
    const css = readFileSync(join(ANKI_DIR, 'style-native.css'), 'utf8')
    expect(css.startsWith('/* lectern-notetype v3 skin:native */')).toBe(true)
    expect(css).toContain('.card.nightMode')
    expect(css).toContain('.lc-front .cloze')
    expect(css).toContain('.lc-tab.is-asked')
    expect(css).toContain('.lc:not(:has(.lc-tab)) .lc-topic')
    expect(css).toContain('.lc-toggle')
    for (const role of ROLES) {
      expect(css, `style-native.css missing .role-${role}`).toContain(`.role-${role}`)
    }
  })
})
