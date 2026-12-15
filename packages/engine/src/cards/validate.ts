/** Pure card validation rules; each returned string is actionable repair feedback. */

import { CLOZE, contentWords, TAG, wordingKey, words } from './model.ts'
import { isRole, isYesNo, LIMITS, ROLES, ROLE_SPECS, type Draft, type RoleSpec } from './roles.ts'

export { isYesNo, LIMITS }

export interface Source {
  slides: number[]
  slideText: (slide: number) => string | undefined
  seenAsImage: (slide: number) => boolean
}

export function validateDraft(draft: Draft, source: Source): string[] {
  if (!isRole(draft.role)) {
    return [`role "${draft.role}" does not exist; use one of: ${ROLES.join(', ')}`]
  }
  const spec = ROLE_SPECS[draft.role]
  const problems: string[] = []
  const front = draft.front.trim()
  const answers = draft.answers.map((a) => a.trim())
  const labels = draft.labels.map((l) => l.trim())

  if (front === '') problems.push('front is empty')
  problems.push(...count('answers', answers, spec.answers), ...count('labels', labels, spec.labels))
  if (answers.some((a) => a === '')) problems.push('an answer is empty')
  if (labels.some((l) => l === '')) problems.push('a label is empty')

  const prose = [
    front,
    ...labels,
    draft.extra,
    ...(spec.back === 'formula' ? answers.slice(1) : answers),
  ]
  problems.push(...plainText(prose))

  if (spec.note === 'cloze') {
    problems.push(...(draft.role === 'cloze' ? clozeSentence(front) : clozeList(front, answers)))
  } else {
    problems.push(...question(front), ...answer(spec, answers, labels))
  }
  if (words(draft.extra) > LIMITS.extraWords) {
    problems.push(`extra has ${words(draft.extra)} words; the limit is ${LIMITS.extraWords}`)
  }
  if (!source.slides.includes(draft.slide)) {
    problems.push(
      `slide ${draft.slide} is not a slide of this concept; use one of: ${source.slides.join(', ')}`,
    )
  }
  if (draft.role === 'code' && labels.length !== answers.length) {
    problems.push(`give one label per answer: ${labels.length} labels, ${answers.length} answers`)
  }
  problems.push(...listing(draft, source))
  return problems
}

function count(slot: string, values: string[], [min, max]: readonly [number, number]): string[] {
  if (values.length >= min && values.length <= max) return []
  const wanted = max === 0 ? 'none' : min === max ? `exactly ${min}` : `${min} to ${max}`
  return [`this role takes ${wanted} ${slot}, got ${values.length}`]
}

function plainText(texts: string[]): string[] {
  const problems: string[] = []
  const all = texts.join('\n')
  if (texts.some((t) => /[\r\n]/.test(t.trim())))
    problems.push('no line breaks; one slot holds one line')
  if ([...all.matchAll(TAG)].some(([tag]) => !/^<\/?su[bp]>$/.test(tag)))
    problems.push('no HTML tags except <sub> and <sup>')
  if (/\*\*/.test(all)) problems.push('no Markdown; mark the key term as ==term==')
  if (/\$[^$\n]*[\\^_{}][^$\n]*\$/.test(all))
    problems.push('write inline maths as \\( \\), not with $')
  return problems
}

function question(front: string): string[] {
  const problems: string[] = []
  if (words(front) > LIMITS.frontWords) {
    problems.push(`front has ${words(front)} words; the limit is ${LIMITS.frontWords}`)
  }
  if (isYesNo(front)) problems.push('front is a yes/no question; ask what, which, why or how')
  if (/\{\{c\d+::/.test(front))
    problems.push('cloze deletions belong to the roles cloze and cloze-list')
  return problems
}

function answer(spec: RoleSpec, answers: string[], labels: string[]): string[] {
  const problems: string[] = []
  const spoken = spec.back === 'formula' ? answers.slice(1) : answers
  const total = spoken.reduce((sum, a) => sum + words(a), 0)
  if (total > LIMITS.answerWords) {
    problems.push(`the answer has ${total} words; the limit is ${LIMITS.answerWords}`)
  }
  if ((spec.back === 'list' || spec.back === 'steps') && answers.length > LIMITS.bullets) {
    problems.push(`the answer has ${answers.length} bullets; the limit is ${LIMITS.bullets}`)
  }
  if (spec.back === 'term' && words(answers[0] ?? '') > LIMITS.termWords) {
    problems.push(`the answer must be one term of at most ${LIMITS.termWords} words`)
  }
  if (spec.back === 'formula' && /\\\[|\\\(|\$/.test(answers[0] ?? '')) {
    problems.push('write the formula as bare TeX, without delimiters')
  }
  for (const a of spoken) {
    const marks = a.match(/==/g)?.length ?? 0
    if (marks % 2 === 1 || marks > 2)
      problems.push('mark at most one key term per answer, as ==term==')
  }
  if (spec.markRequired && !/==[^=]+==/.test(answers[0] ?? '')) {
    problems.push('wrap the key term of the answer as ==term==')
  }
  if (labels.some((l) => words(l) > LIMITS.slotWords)) {
    problems.push(`a label has more than ${LIMITS.slotWords} words`)
  }
  return problems
}

const MATERIAL =
  /\b(?:slides?|folien?|wrap-up)\b|\b(?:the|this|last|previous|next|today[’']?s)\s+(?:lecture\b|(?:session|class)(?=\s*(?:[:,;.?!]|$)))|\b(?:session|lecture|sitzung|vorlesung|einheit|kapitel)\s+(?:\d+|[ivx]+)(?![-\p{L}\p{N}])|\bclass\s+\d+(?![-\p{L}\p{N}])|\blecture[’']s\b|\bin class(?=\s*(?:[:,;.?!]|$))|\btoday[’']?s\s+(?:two\s+)?topics\b|\b(?:der|dieser|letzten?|heutigen?)\s+(?:vorlesung|sitzung)\b/iu

export function leansOnSlides(draft: Draft): string[] {
  if (!MATERIAL.test(draft.front)) return []
  return [
    'the question refers to the slides or the session; ask about the subject itself, so that the card stands without the slides',
  ]
}

const NO_VALUE =
  /\b(?:not|nicht)\s+(?:stated|specified|given|mentioned|named|applicable|shown|angegeben|genannt|erwähnt)\b|^(?:none|n\/a|unknown|unspecified|unnamed|unklar|keine angabe|unbekannt)\b|\bunspecified\s+(?:crisis|stage|phase|step|value|reason|factor|item|name)\b|\bno specific\b|\bnicht\s+näher\b/i

const DOUBLED_PREFIX = /^([^:\n]*\p{L}[^:\n]{0,39}):\s*\1:\s+/iu

const UNANSWERABLE =
  /\b(?:cannot be determined|cannot determine|not enough information|cannot be answered|missing (?:from the|the) (?:diagram|figure|table|schema|query|schedule|options)|without the (?:diagram|figure|table|schema|query|schedule|options)|nicht (?:eindeutig )?bestimmbar|lässt sich nicht bestimmen|lassen sich .{0,30}nicht bestimmen|ohne (?:diagramm|abbildung|tabelle|schema|anfrage|historie|angaben)|(?:zeilen|angaben|daten|diagramm|historie|anfrage).{0,25}\bfehlen\b|\bfehlen\b.{0,25}(?:zeilen|angaben|daten|diagramm|historie|anfrage))\b/iu

const UNSEEN_OPTIONS =
  /\b(?:options?|antwort(?:en|möglichkeiten)?)\s+[A-E]\s*(?:[-,\u2013]|to|bis|und|and|&)\s*[A-E]\b/i

const GENERIC_CONTRAST =
  /^(?:how\s+do(?:es)?\s+(?:(?:they|both|the\s+two\b.*|.+?\b(?:and|vs\.?|versus|or)\b.+?)\s+differ|.+?\s+differ\s+from\s+.+?)|what\s+(?:is|are)\s+the\s+(?:main\s+)?differences?\s+between\s+.+|wie\s+unterscheiden\s+sich\s+.+|was\s+(?:ist|sind)\s+(?:der|die)\s+unterschiede?\s+zwischen\s+.+)\??$/i

const CONTRAST_DIMENSION =
  /\b(?:in|on|regarding|with respect to|in terms of|by|for|bei|hinsichtlich|bezüglich|im hinblick auf)\b/i

const stems = (text: string): string[] => {
  const plain = text.replace(/==/g, '')
  return [...contentWords(plain).map((w) => w.slice(0, 5)), ...(plain.match(/\p{N}+/gu) ?? [])]
}

export function saysNothing(draft: Draft): string[] {
  if (!isRole(draft.role)) return []
  const spec = ROLE_SPECS[draft.role]
  const front = draft.front.trim()
  const answers = draft.answers.map((a) => a.trim())
  const labels = draft.labels.map((l) => l.trim())
  const extra = draft.extra.trim()
  const asked = new Set(stems(front))
  const fresh = (text: string, known: Set<string>) => stems(text).filter((s) => !known.has(s))
  const problems: string[] = []
  const hasDoubled = (text: string) => DOUBLED_PREFIX.test(text.replace(/==/g, ''))

  if ([front, ...labels, ...answers].some(hasDoubled)) {
    problems.push('repeated prefix; write the label once')
  }
  let hasPlaceholder = false
  if (
    [front, ...answers, extra].some((text) => {
      const clean = text.replace(/==/g, '').trim()
      return UNANSWERABLE.test(clean) || UNSEEN_OPTIONS.test(clean)
    })
  ) {
    hasPlaceholder = true
    problems.push(
      'the card says information is missing or refers to unseen exam options; state a standalone fact or drop the card',
    )
  }
  if (draft.role !== 'contrast') {
    const values =
      draft.role === 'cloze'
        ? [...front.matchAll(CLOZE)].map((m) => m[2]!.trim())
        : spec.back === 'formula'
          ? answers.slice(1)
          : answers
    if (values.some((v) => NO_VALUE.test(v.replace(/==/g, '').trim()))) {
      hasPlaceholder = true
      problems.push(
        'the answer is a placeholder ("not stated" / "unspecified"); state the actual fact or drop the card',
      )
    }
  }

  if (spec.back === 'term') {
    const term = wordingKey(answers[0] ?? '')
    if (term !== '' && ` ${wordingKey(front)} `.includes(` ${term} `)) {
      problems.push(
        `the question already contains its answer "${answers[0]}"; ask without naming it`,
      )
    }
    return problems
  }
  if (draft.role === 'contrast') {
    const colon = front.indexOf(':')
    const prefixNamesSides =
      colon > 0 && /\b(?:vs\.?|versus|and|und|or|oder)\b/i.test(front.slice(0, colon))
    const contrastBody = prefixNamesSides ? front.slice(colon + 1).trim() : front
    if (
      (GENERIC_CONTRAST.test(front) || (prefixNamesSides && GENERIC_CONTRAST.test(contrastBody))) &&
      !CONTRAST_DIMENSION.test(contrastBody)
    ) {
      problems.push('name the dimension both sides differ on, not just that they differ')
    }
    if (wordingKey(answers[0] ?? '') === wordingKey(answers[1] ?? '')) {
      problems.push('both sides have the same value; a contrast needs two different values')
    }
    const given = new Set([...asked, ...stems(labels.join(' '))])
    answers.forEach((value, i) => {
      const label = labels[i] ?? ''
      const own = new Set(stems(label))
      const clean = value.replace(/==/g, '').trim()
      if (NO_VALUE.test(clean)) {
        problems.push(`the side "${label}" has no value; a contrast needs what holds for each side`)
      } else if (
        label !== '' &&
        !hasDoubled(value) &&
        clean.toLowerCase().startsWith(`${label.toLowerCase()}:`)
      ) {
        problems.push(`the value of "${label}" repeats its label prefix; write only the value`)
      } else if (stems(value).some((s) => own.has(s)) && fresh(value, given).length === 0) {
        problems.push(
          `the value of "${label}" only repeats its label; say what holds for that side`,
        )
      }
    })
    return problems
  }
  if ((draft.role === 'definition' || draft.role === 'why') && !hasPlaceholder) {
    const marked = /==([^=]+)==/.exec(answers[0] ?? '')?.[1]
    const named = (text: string) =>
      stems(text).length > 0
        ? fresh(text, asked).length === 0
        : ` ${wordingKey(front)} `.includes(` ${wordingKey(text)} `)
    if (marked && !named(marked)) return problems
    if (fresh(answers.join(' '), asked).length < 2) {
      problems.push('the answer only repeats the question; say what the slide adds')
      return problems
    }
    if (marked) {
      problems.push(
        `"${marked}" is marked but the question already names it; mark the words that answer the question`,
      )
    }
  }
  return problems
}

function clozeSentence(text: string): string[] {
  const problems: string[] = []
  const deletions = [...text.matchAll(CLOZE)].map((m) => ({ n: Number(m[1]), text: m[2]!.trim() }))
  const rest = text.replace(CLOZE, ' ')
  if (deletions.length === 0) return ['a cloze needs at least one deletion written as {{c1::item}}']
  if (/\{\{|\}\}/.test(rest)) problems.push('a deletion is not closed properly; write {{c1::item}}')
  if (deletions.length > LIMITS.deletions) {
    problems.push(`the cloze has ${deletions.length} deletions; the limit is ${LIMITS.deletions}`)
  }
  const numbers = deletions.map((d) => d.n).sort((a, b) => a - b)
  if (numbers.some((n, i) => n !== i + 1)) {
    problems.push('number the deletions c1, c2, c3 in order and use each number once')
  }
  for (const d of deletions) {
    if (d.text === '') problems.push('a deletion is empty')
    if (d.text.includes('::')) problems.push('no hints inside a deletion; write {{c1::item}}')
    if (words(d.text) > LIMITS.deletionWords) {
      problems.push(`the deletion "${d.text}" has more than ${LIMITS.deletionWords} words`)
    }
  }
  if (words(rest) < 3) problems.push('the sentence around the deletions is too short to be a cue')
  if (words(text) > LIMITS.clozeWords) {
    problems.push(`the cloze has ${words(text)} words; the limit is ${LIMITS.clozeWords}`)
  }
  return problems
}

function clozeList(lead: string, items: string[]): string[] {
  const problems: string[] = []
  if (words(lead) > LIMITS.frontWords) {
    problems.push(`the lead-in has ${words(lead)} words; the limit is ${LIMITS.frontWords}`)
  }
  if (/\{\{|\}\}/.test([lead, ...items].join(' '))) {
    problems.push('write the list items as plain text; code adds the deletions')
  }
  for (const item of items) {
    if (item.includes('::') && !/\{\{|\}\}/.test(item)) {
      problems.push(
        `the item "${item}" holds "::", which Anki reads as a hint; write it without "::"`,
      )
    }
    if (words(item) > LIMITS.deletionWords) {
      problems.push(`the item "${item}" has more than ${LIMITS.deletionWords} words`)
    }
  }
  return problems
}

function listing(draft: Draft, source: Source): string[] {
  const lines = draft.code.split('\n').filter((line) => line.trim() !== '')
  if (draft.role !== 'code')
    return lines.length > 0 ? ['only the role code takes a listing; leave code empty'] : []
  const problems: string[] = []
  if (lines.length === 0) problems.push('a code card needs the listing in the code slot')
  if (lines.length > LIMITS.codeLines) {
    problems.push(`the listing has ${lines.length} lines; the limit is ${LIMITS.codeLines}`)
  }
  if (lines.some((line) => line.length > LIMITS.codeChars)) {
    problems.push(`a line of the listing has more than ${LIMITS.codeChars} characters`)
  }
  const squeeze = (text: string) => text.replace(/\s+/g, '')
  const slide = squeeze(source.slideText(draft.slide) ?? '')
  if (!source.seenAsImage(draft.slide) && lines.some((line) => !slide.includes(squeeze(line)))) {
    problems.push(
      `copy the listing from slide ${draft.slide} line by line; a line is not on the slide`,
    )
  }
  return problems
}

export function tooLong(draft: Draft): boolean {
  if (!isRole(draft.role)) return false
  const spec = ROLE_SPECS[draft.role]
  const front = draft.front.trim()
  if (draft.role === 'cloze') {
    return words(front) > LIMITS.clozeWords || [...front.matchAll(CLOZE)].length > LIMITS.deletions
  }
  if (draft.role === 'cloze-list') return draft.answers.length > LIMITS.deletions
  const spoken = spec.back === 'formula' ? draft.answers.slice(1) : draft.answers
  const total = spoken.reduce((sum, a) => sum + words(a), 0)
  return (
    words(front) > LIMITS.frontWords ||
    total > LIMITS.answerWords ||
    ((spec.back === 'list' || spec.back === 'steps') && draft.answers.length > LIMITS.bullets)
  )
}
