import type { Answer, DecisionsPort, ModelPort, ModelRequest, Question } from '../ports.ts'
import { FILE_KINDS } from '../sort.ts'

const take = (text: string, n: number) => text.split(/\s+/).slice(0, n).join(' ')
const free = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0 }
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Schema = {
  properties?: Record<string, Schema>
  items?: Schema
  anyOf?: Schema[]
  enum?: string[]
}

function read(request: ModelRequest): unknown {
  const slide = Number(/^Read slide (\d+) /.exec(request.prompt)![1])
  const lines = (/^Its text: (.*)$/m.exec(request.prompt)?.[1] ?? '').split(' / ').filter(Boolean)
  if (slide === 1 || lines.length < 2) return { facts: [] }
  const concept = take(lines[0]!, 5)
  return { facts: lines.slice(1, 4).map((text) => ({ concept, text, items: 0 })) }
}

function group(request: ModelRequest): unknown {
  const concepts: { name: string; facts: string[] }[] = []
  for (const [, id, name] of request.prompt.matchAll(/^(F\d+) \(slide \d+\) ([^:]+): /gm)) {
    const known = concepts.find((c) => c.name === name)
    if (known) known.facts.push(id!)
    else concepts.push({ name: name!, facts: [id!] })
  }
  const topics = []
  for (let i = 0; i < concepts.length; i += 3) {
    const part = concepts.slice(i, i + 3)
    topics.push({ name: part[0]!.name, concepts: part })
  }
  const first = /^\[1\] (.*)$/m.exec(request.context)?.[1]?.split(' / ')[0] ?? 'Lecture'
  return { title: take(first, 4).slice(0, 32), topics, repeats: [] }
}

function fillForm(concept: string, told: string, fields: string[]): Record<string, unknown> {
  const fact = take(told, 20)
  const words = fact.split(' ')
  const keyFrom = Math.max(0, words.length - 2)
  if (fields.includes('answer')) {
    const asks =
      words.length > 4
        ? `how does the statement beginning "${take(fact, 3)}" go on?`
        : `which point starts with the letter "${fact.charAt(0).toUpperCase()}"?`
    return {
      question: `${concept}: ${asks}`,
      answer: `${words.slice(0, keyFrom).join(' ')} ==${words.slice(keyFrom).join(' ')}==`.trim(),
      extra: '',
    }
  }
  if (fields.includes('term')) {
    return {
      question: `Which concept does this describe: ${take(fact, 12)}?`,
      term: concept,
      extra: '',
    }
  }
  return Object.fromEntries(fields.map((field) => [field, field === 'extra' ? '' : take(fact, 4)]))
}

function fillAll(request: ModelRequest): unknown {
  const concept = /^Concept: (.+)$/m.exec(request.prompt)?.[1] ?? ''
  const forms = (request.schema as Schema).properties!.cards!.items!.anyOf!
  const cards = request.prompt
    .split(/^Fact to test: /m)
    .slice(1)
    .map((block, i) => {
      const fact = /^(.+) \(slide \d+\)$/m.exec(block)?.[1] ?? ''
      const role = /^Card type: ([^.]+)\./m.exec(block)?.[1] ?? ''
      const form = forms.find((f) => f.properties!.cardType!.enum![0] === role)!
      const fields = Object.keys(form.properties!).filter((f) => f !== 'card' && f !== 'cardType')
      return { card: String(i + 1), cardType: role, ...fillForm(concept, fact, fields) }
    })
  return { cards }
}

function fill(request: ModelRequest): Record<string, unknown> {
  const concept = /^Concept: (.+)$/m.exec(request.prompt)?.[1] ?? ''
  const fact = /^Fact to test: (.+) \(slide \d+\)$/m.exec(request.prompt)?.[1] ?? ''
  const schema = request.schema as Schema
  const form = request.task === 'split' ? schema.properties!.cards!.items! : schema
  return fillForm(concept, fact, Object.keys(form.properties ?? {}))
}

export function offlineModel(delayMs = 0): ModelPort {
  return {
    model: 'offline',
    price: { input: 0, cachedInput: 0, output: 0, fast: 1 },
    async complete(request) {
      await wait(delayMs)
      let data: unknown
      if (request.context.startsWith('Exam paper:')) {
        const asked = request.context
          .split(/\n| \/ /)
          .map((l) => l.trim())
          .filter((l) => l.endsWith('?'))
        data = { questions: asked.map((text, i) => ({ number: String(i + 1), text })) }
      } else if (request.prompt.includes('Sort the questions into families')) {
        const asked = [...request.prompt.matchAll(/^(Q\d+) \([^)]*\) (.+)$/gm)]
        const lecture = /^Lecture (\d+) [^:]*: ([^;\n]*)/m.exec(request.prompt)
        data = {
          families: asked.map(([, id, text]) => ({
            question: text!,
            members: [id!],
            lecture: Number(lecture?.[1] ?? 1),
            concept: lecture?.[2] ?? 'Exam',
          })),
        }
      } else if (request.prompt.startsWith('A question past exams')) {
        data = {
          standalone: true,
          answer: 'An answer to this past exam question, written without the slides.',
          items: 0,
          slide: 0,
          fromSlides: false,
        }
      } else if (request.task === 'read') data = read(request)
      else if (request.task === 'map') data = group(request)
      else if (request.task === 'fill') data = fillAll(request)
      else if (request.task === 'split') data = { cards: [fill(request)] }
      else data = fill(request)
      request.onUsage(free)
      return data
    },
  }
}

function decide(question: Question, context: string): Answer {
  if (question.type === 'score') {
    const sum = [...context].reduce((total, letter) => total + letter.charCodeAt(0), 0)
    return { type: 'score', score: 1.5 + (sum % 10) / 10 }
  }
  if (question.type === 'predicate') return { type: 'predicate', probability: 0.1 }
  if (question.choices === FILE_KINDS) {
    const pages = context.split('Its first pages:\n')[1] ?? ''
    if (/^(exam|klausur)\b/im.test(pages))
      return { type: 'choice', choice: 'exam', probability: 0.9 }
    return { type: 'choice', choice: 'slides', probability: pages.trim() ? 0.9 : 0.2 }
  }
  return { type: 'choice', choice: 'definition', probability: 0.9 }
}

export function offlineDecisions(delayMs = 0): DecisionsPort {
  return {
    model: 'offline',
    price: { input: 0 },
    async decide(request) {
      await wait(delayMs)
      request.onUsage(free)
      return request.questions.map((question) => decide(question, request.context))
    },
  }
}
