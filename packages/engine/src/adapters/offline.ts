import type { ModelPort, ModelRequest } from '../ports.ts'

const CONCEPT_WORDS = 5
const FACTS = 3
const SLIDES_PER_TOPIC = 3

const take = (text: string, n: number) => text.split(/\s+/).slice(0, n).join(' ')

function read(request: ModelRequest): unknown {
  const slide = Number(/^Read slide (\d+) /.exec(request.prompt)![1])
  const lines = (/^Its text: (.*)$/m.exec(request.prompt)?.[1] ?? '').split(' / ').filter(Boolean)
  if (slide === 1 || lines.length < 2) return { facts: [] }
  const concept = take(lines[0]!, CONCEPT_WORDS)
  return {
    facts: lines.slice(1, 1 + FACTS).map((text) => {
      const sum = [...`${concept}\n${text}`].reduce((n, c) => n + c.charCodeAt(0), 0)
      return { concept, text, items: 0, worth: 1.5 + (sum % 10) / 10 }
    }),
  }
}

function group(request: ModelRequest): unknown {
  const facts = [...request.prompt.matchAll(/^(F\d+) \(slide \d+\) ([^:]+): /gm)]
  const concepts: { name: string; facts: string[] }[] = []
  for (const [, id, name] of facts) {
    const known = concepts.find((c) => c.name === name)
    if (known) known.facts.push(id!)
    else concepts.push({ name: name!, facts: [id!] })
  }
  const topics = []
  for (let i = 0; i < concepts.length; i += SLIDES_PER_TOPIC) {
    const part = concepts.slice(i, i + SLIDES_PER_TOPIC)
    topics.push({ name: part[0]!.name, concepts: part })
  }
  const first = /^\[1\] (.*)$/m.exec(request.context)?.[1]?.split(' / ')[0] ?? 'Lecture'
  return { title: take(first, 4).slice(0, 32), topics, repeats: [] }
}

function fillCard(concept: string, told: string, kind: 'qa' | 'cloze') {
  const fact = take(told, 20)
  const words = fact.split(' ')
  if (kind === 'cloze') {
    const mid = Math.max(1, Math.floor(words.length / 2))
    return {
      kind: 'cloze',
      front:
        `${words.slice(0, mid).join(' ')} {{c1::${words.slice(mid, mid + 2).join(' ')}}} ${words.slice(mid + 2).join(' ')}`.trim(),
      back: '',
      extra: '',
      code: '',
      showSlide: false,
    }
  }
  const keyFrom = Math.max(0, words.length - 2)
  const asks =
    words.length > 4
      ? `how does the statement beginning "${take(fact, 3)}" go on?`
      : `which point starts with the letter "${fact.charAt(0).toUpperCase()}"?`
  return {
    kind: 'qa',
    front: `${concept}: ${asks}`,
    back: `${words.slice(0, keyFrom).join(' ')} ==${words.slice(keyFrom).join(' ')}==`.trim(),
    extra: '',
    code: '',
    showSlide: false,
  }
}

function fillAll(request: ModelRequest): unknown {
  const concept = /^Concept: (.+)$/m.exec(request.prompt)?.[1] ?? ''
  const cards = request.prompt
    .split(/^Fact to test: /m)
    .slice(1)
    .map((block, i) => {
      const fact = /^(.+) \(slide \d+\)$/m.exec(block)?.[1] ?? ''
      const kind = (/^Card kind: (qa|cloze)\./m.exec(block)?.[1] ?? 'qa') as 'qa' | 'cloze'
      return { card: String(i + 1), ...fillCard(concept, fact, kind) }
    })
  return { cards }
}

function fillOne(request: ModelRequest): unknown {
  const concept = /^Concept: (.+)$/m.exec(request.prompt)?.[1] ?? ''
  const fact = /^Fact to test: (.+) \(slide \d+\)$/m.exec(request.prompt)?.[1] ?? ''
  const kind = (/^Card kind: (qa|cloze)\./m.exec(request.prompt)?.[1] ?? 'qa') as 'qa' | 'cloze'
  return fillCard(concept, fact, kind)
}

const free = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0 }
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function offlineModel(delayMs = 0): ModelPort {
  return {
    model: 'offline',
    price: { input: 0, cachedInput: 0, output: 0, fast: 1 },
    async complete(request) {
      await wait(delayMs)
      const data =
        request.task === 'read'
          ? read(request)
          : request.task === 'map'
            ? group(request)
            : request.task === 'fill'
              ? fillAll(request)
              : fillOne(request)
      request.onUsage(free)
      return data
    },
  }
}
