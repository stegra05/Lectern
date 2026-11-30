import { CLOZE, contentWords, TAG, wordingKey, words, type Slots } from './model.ts'

export const LIMITS = {
  frontWords: 20,
  answerWords: 25,
  extraWords: 40,
  clozeWords: 45,
  deletions: 5,
  deletionWords: 8,
  codeLines: 16,
  codeChars: 60,
} as const
export const FORM_LIMITS = {
  front: LIMITS.frontWords,
  answer: LIMITS.answerWords,
  extra: LIMITS.extraWords,
  gapSentence: LIMITS.clozeWords,
} as const
export interface Problem {
  field: 'front' | 'back' | 'extra' | 'code' | 'card'
  message: string
}

const YES_NO = new Set(
  'is are were do does did can could should would will has have had ist sind war waren kann können hat haben wird werden gibt darf muss soll sollte'.split(
    ' ',
  ),
)
export const isYesNo = (front: string) =>
  YES_NO.has(
    (front.trim().split(/\s+/)[0] ?? '').toLowerCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''),
  )

const MATERIAL =
  /\b(?:slides?|folien?|wrap-up)\b|\b(?:the|this|last|previous|next|today[’']?s)\s+(?:lecture\b|(?:session|class)(?=\s*(?:[:,;.?!]|$)))|\blecture[’']s\b|\bin class(?=\s*(?:[:,;.?!]|$))|\btoday[’']?s\s+(?:two\s+)?topics\b|\b(?:der|dieser|letzten?|heutigen?)\s+(?:vorlesung|sitzung)\b/i
const LOGISTICS =
  /\b(?:syllabus|office hours|grading policy|exam dates?|midterm date|final exam date|homework deadline|submission deadline|teaching assistant|course schedule)\b/i
const stems = (text: string) => {
  const plain = text.replace(/==/g, '')
  return [...contentWords(plain).map((w) => w.slice(0, 5)), ...(plain.match(/\p{N}+/gu) ?? [])]
}

function checkPlain(field: Problem['field'], text: string, problems: Problem[]): void {
  if (/[\r\n]/.test(text.trim()))
    problems.push({ field, message: 'No line breaks; keep it on one line.' })
  if ([...text.matchAll(TAG)].some(([tag]) => !/^<\/?su[bp]>$/.test(tag)))
    problems.push({ field, message: 'No HTML tags except <sub> and <sup>.' })
  if (/\*\*/.test(text))
    problems.push({ field, message: 'No Markdown; mark the key term as ==term==.' })
  if (/\$[^$\n]*[\\^_{}][^$\n]*\$/.test(text))
    problems.push({ field, message: 'Write inline maths as \\( \\), not with $.' })
}

export function validateSlots(slots: Slots, opts?: { model?: boolean }): Problem[] {
  const problems: Problem[] = []
  const front = slots.front.trim(),
    back = slots.back.trim(),
    extra = slots.extra.trim()
  const over = (field: Problem['field'], n: number, limit: number) =>
    n > limit && problems.push({ field, message: `It has ${n} words. The limit is ${limit}.` })

  if (front === '')
    problems.push({
      field: 'front',
      message: slots.kind === 'cloze' ? 'Write the sentence.' : 'Write the question.',
    })
  checkPlain('front', front, problems)
  checkPlain('extra', extra, problems)
  over('extra', words(extra), LIMITS.extraWords)

  if (slots.kind === 'qa') {
    over('front', words(front), LIMITS.frontWords)
    if (front !== '' && isYesNo(front))
      problems.push({
        field: 'front',
        message: 'A yes or no question teaches little. Ask what, which, why or how.',
      })
    if (/\{\{c\d+::/.test(front))
      problems.push({ field: 'front', message: 'Cloze deletions belong on a gap card.' })
    checkPlain('back', back, problems)
    if (back === '') problems.push({ field: 'back', message: 'Write the answer.' })
    else over('back', words(back), LIMITS.answerWords)
    const marks = back.match(/==/g)?.length ?? 0
    if (marks % 2 === 1 || marks > 2)
      problems.push({ field: 'back', message: 'Mark at most one key term as ==term==.' })
    if (slots.code && slots.code.trim() !== '') {
      const lines = slots.code.split('\n').filter((l) => l.trim() !== '')
      if (lines.length > LIMITS.codeLines)
        problems.push({
          field: 'code',
          message: `The listing has ${lines.length} lines. The limit is ${LIMITS.codeLines}.`,
        })
      if (lines.some((l) => l.length > LIMITS.codeChars))
        problems.push({
          field: 'code',
          message: `A line of the listing has more than ${LIMITS.codeChars} characters.`,
        })
    }
  } else {
    const deletions = [...front.matchAll(CLOZE)].map((m) => ({
      n: Number(m[1]),
      text: (m[2] ?? '').trim(),
    }))
    const rest = front.replace(CLOZE, ' ')
    if (front !== '' && deletions.length === 0)
      problems.push({ field: 'front', message: 'Add at least one gap written as {{c1::item}}.' })
    else {
      if (/\{\{|\}\}/.test(rest))
        problems.push({ field: 'front', message: 'Close every gap cleanly as {{c1::item}}.' })
      if (deletions.length > LIMITS.deletions)
        problems.push({ field: 'front', message: `Hide at most ${LIMITS.deletions} parts.` })
      if (
        deletions
          .map((d) => d.n)
          .sort((a, b) => a - b)
          .some((n, i) => n !== i + 1)
      )
        problems.push({ field: 'front', message: 'Number the gaps c1, c2, c3 in order.' })
      for (const d of deletions) {
        if (d.text === '') problems.push({ field: 'front', message: 'A gap cannot be empty.' })
        if (d.text.includes('::'))
          problems.push({ field: 'front', message: 'No hints inside a gap; write {{c1::item}}.' })
        if (words(d.text) > LIMITS.deletionWords)
          problems.push({
            field: 'front',
            message: `Each hidden part has at most ${LIMITS.deletionWords} words.`,
          })
      }
      if (words(rest) < 3)
        problems.push({
          field: 'front',
          message: 'The sentence around the gaps is too short to be a cue.',
        })
      over('front', words(front), LIMITS.clozeWords)
    }
  }

  if (opts?.model && problems.length === 0) {
    if (LOGISTICS.test(`${front} ${back}`))
      problems.push({
        field: 'front',
        message: 'is about the organisation of the course, not its subject',
      })
    if (!slots.showSlide && MATERIAL.test(front))
      problems.push({
        field: 'front',
        message:
          'The question refers to the slides or the session; ask about the subject itself so the card stands alone.',
      })
    if (slots.kind === 'qa') {
      const asked = new Set(stems(front))
      const fresh = (text: string) => stems(text).filter((s) => !asked.has(s))
      const marked = /==([^=]+)==/.exec(back)?.[1]
      const named =
        marked !== undefined &&
        (stems(marked).length > 0
          ? fresh(marked).length === 0
          : ` ${wordingKey(front)} `.includes(` ${wordingKey(marked)} `))
      if (named)
        problems.push({
          field: 'back',
          message: `"${marked}" is marked but already in the question; mark the words that answer it.`,
        })
      else if (!marked && fresh(back).length < 2)
        problems.push({
          field: 'back',
          message: 'The answer only repeats the question; say what the slide adds.',
        })
    }
  }
  return problems
}
