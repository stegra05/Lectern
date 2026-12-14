import renderMathInElement from 'katex/contrib/auto-render'
import 'katex/dist/katex.min.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Card, Lecture } from '../../../../shared/contract.ts'
import { selectedCards, useStore } from '../../store.ts'
import { lectureColour, plural, two } from '../../lecture.ts'
import { Icon } from '../../ui/Icon.tsx'
import { stripHtml } from '../QuickJump.tsx'
import { SlideThumb } from '../SlideThumb.tsx'
import { CardEditor } from './CardEditor.tsx'

export const ROLE_NAMES: Record<string, string> = {
  definition: 'Definition',
  reverse: 'Reverse',
  contrast: 'Contrast',
  chain: 'Chain',
  'name-two': 'Name two',
  why: 'Why',
  case: 'Case',
  formula: 'Formula',
  code: 'Code',
  diagram: 'Diagram',
  cloze: 'Fill the gap',
  'cloze-list': 'Fill the list',
}

export const roleName = (role: string | undefined) => (role && ROLE_NAMES[role]) || 'Card'

export function CardsPanel({ close }: { close: ReactNode }) {
  const course = useStore((s) => s.course)
  const view = useStore((s) => s.view)
  const editing = useStore((s) => s.editor !== null)
  const writeCard = useStore((s) => s.writeCard)
  const [query, setQuery] = useState('')
  const [prevScope, setPrevScope] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)
  const scope =
    view.level === 'lecture' ? `${view.lecture}:${view.topic ?? ''}:${view.concept ?? ''}` : ''
  if (scope !== prevScope) {
    setPrevScope(scope)
    if (query) setQuery('')
  }

  if (!course || view.level !== 'lecture') return null
  if (editing) return <CardEditor close={close} />
  const lecture = course.lectures.find((l) => l.number === view.lecture)
  if (!lecture) return null

  const cards = selectedCards(lecture, view)
  const q = query.trim().toLowerCase()
  const shown = q
    ? cards.filter((c) =>
        [
          stripHtml(c.fields.Front ?? ''),
          stripHtml(c.fields.Back ?? ''),
          stripHtml(c.fields.Text ?? ''),
          stripHtml(c.fields.Extra ?? ''),
          c.fields.Role,
          roleName(c.fields.Role),
          c.concept.name,
        ].some((s) => s?.toLowerCase().includes(q)),
      )
    : cards
  const concept = view.concept
    ? lecture.topics.flatMap((t) => t.concepts).find((c) => c.id === view.concept)
    : undefined
  const topic = concept
    ? lecture.topics.find((t) => t.concepts.some((c) => c.id === concept.id))?.name
    : view.topic !== undefined
      ? lecture.topics[view.topic]?.name
      : undefined
  const name = concept?.name ?? topic ?? lecture.title
  const crumb = concept || topic ? [lecture.title, concept ? topic : null] : ['Whole lecture']
  const inView = lecture.topics
    .filter((_, i) => view.topic === undefined || i === view.topic)
    .flatMap((t) => t.concepts)
    .filter((c) => !view.concept || c.id === view.concept)
  const names = new Set(inView.map((c) => c.name))
  const dropped = lecture.dropped.filter((d) => names.has(d.concept))

  return (
    <>
      <div className="cards-head">
        <div className="cards-crumb">
          <span className="lec-chip" style={{ background: lectureColour(lecture.number) }}>
            {two(lecture.number)}
          </span>
          <span className="cards-crumb-text">{crumb.filter(Boolean).join(' · ')}</span>
          {close}
        </div>
        <h1 className="cards-title">{name}</h1>
        <p className="panel-note">{q ? `${shown.length} of ${summary(cards)}` : summary(cards)}</p>
        {cards.length > 0 && (
          <div className="cards-filter">
            <input
              ref={filterRef}
              className="field"
              aria-label="Filter cards"
              placeholder="Filter cards..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="icon-btn"
                aria-label="Clear filter"
                onClick={() => {
                  setQuery('')
                  filterRef.current?.focus()
                }}
              >
                <Icon name="close" size={11} stroke={1.8} />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="cards-body">
        {shown.length > 0 ? (
          <ul className="panel-group">
            {shown.map((card) => (
              <CardRow key={card.id} card={card} lecture={lecture} course={course.id} />
            ))}
          </ul>
        ) : q ? (
          <p className="panel-note">No matching cards.</p>
        ) : null}
        {inView[0] && (
          <button
            type="button"
            className="btn cards-add"
            data-return="new"
            onClick={() => void writeCard(inView[0]!.id)}
          >
            <Icon name="plus" size={13} stroke={1.6} />
            Add your own card
          </button>
        )}
        {dropped.length > 0 && (
          <section className="cards-dropped" aria-label="Left out">
            <h2 className="panel-h2">Left out</h2>
            <ul className="panel-group">
              {dropped.map((d) => (
                <li key={`${d.concept}-${d.role}-${d.front}`} className="cards-dropped-row">
                  <span className="chip">{roleName(d.role)}</span>
                  <span className="cards-dropped-text">
                    <b>{d.front}</b>
                    <span className="panel-note">{d.problems.join('; ')}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  )
}

function summary(cards: Card[]): string {
  if (cards.length === 0) return 'No cards here'
  const slides = cards.map((c) => c.slide)
  const low = Math.min(...slides)
  const high = Math.max(...slides)
  return `${plural(cards.length, 'card')} from ${low === high ? `slide ${low}` : `slides ${low} to ${high}`}`
}

function questionOf(card: Card): string {
  const html =
    card.fields.Text !== undefined
      ? card.fields.Text.replace(/\{\{c\d+::.*?\}\}/g, '...')
      : (card.fields.Front ?? '')
  return (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').trim()
}

function CardRow({ card, lecture, course }: { card: Card; lecture: Lecture; course: string }) {
  const editCard = useStore((s) => s.editCard)
  const f = card.fields
  const cloze = f.Text !== undefined
  return (
    <li className="cards-row">
      <span className="cards-side">
        <SlideThumb course={course} lecture={lecture.number} slide={card.slide} />
        <span className="chip">{card.own ? 'Yours' : roleName(f.Role)}</span>
      </span>
      <span className="cards-text">
        {!cloze && <Tex as="b" className="cards-front" html={f.Front ?? ''} />}
        <Tex
          as="span"
          className="cards-back"
          html={cloze ? clozeAnswer(f.Text ?? '') : answer(f.Back ?? '', f.Slots ?? '')}
        />
        {card.exam?.fromSlides === false && (
          <span className="chip cards-offslide">Not on slides</span>
        )}
      </span>
      <button
        type="button"
        className="icon-btn cards-edit"
        data-return={card.id}
        aria-label={`Edit the card: ${questionOf(card)}`}
        onClick={() => void editCard(card)}
      >
        <Icon name="pencil" size={14} stroke={1.4} />
      </button>
    </li>
  )
}

function Tex({ as: Tag, className, html }: { as: 'b' | 'span'; className: string; html: string }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!ref.current) return
    ref.current.innerHTML = html
    renderMathInElement(ref.current, {
      delimiters: [
        { left: '\\[', right: '\\]', display: true },
        { left: '\\(', right: '\\)', display: false },
      ],
      throwOnError: false,
    })
  }, [html])
  return <Tag ref={ref} className={className} />
}

const clozeAnswer = (text: string) => text.replace(/\{\{c\d+::(.*?)\}\}/g, '<mark>$1</mark>')

function answer(back: string, slots: string): string {
  if (!slots || !back.includes('<li')) return back
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body
  const labels = [...parse(slots).querySelectorAll('span')].map((s) => s.innerHTML)
  const body = parse(back)
  const items = [...body.querySelectorAll('li')]
  if (labels.length !== items.length || labels.some((l) => !l)) return back
  items.forEach((li, i) => {
    li.innerHTML = `<span class="cards-slot">${labels[i]}:</span> ${li.innerHTML}`
  })
  return body.innerHTML
}
