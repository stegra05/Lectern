import type { ReactNode } from 'react'
import type { Card, Lecture } from '../../../../shared/contract.ts'
import { selectedCards, useStore } from '../../store.ts'
import { lectureColour, plural, two } from '../../lecture.ts'
import { Icon } from '../../ui/Icon.tsx'
import { Tex } from '../../ui/Tex.tsx'
import { SlideThumb } from '../SlideThumb.tsx'
import { CardEditor } from './CardEditor.tsx'

export function CardsPanel({ close }: { close: ReactNode }) {
  const course = useStore((s) => s.course)
  const view = useStore((s) => s.view)
  const editing = useStore((s) => s.editor !== null)
  const writeCard = useStore((s) => s.writeCard)
  if (!course || view.level !== 'lecture') return null
  if (editing) return <CardEditor close={close} />
  const lecture = course.lectures.find((l) => l.number === view.lecture)
  if (!lecture) return null

  const cards = selectedCards(lecture, view)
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
      <div className="cards-head col">
        <div className="cards-crumb row">
          <span className="lec-chip" style={{ background: lectureColour(lecture.number) }}>
            {two(lecture.number)}
          </span>
          <span className="cards-crumb-text clip flex1">{crumb.filter(Boolean).join(' · ')}</span>
          {close}
        </div>
        <h1 className="cards-title">{name}</h1>
        <p className="panel-note">{summary(cards)}</p>
      </div>
      <div className="cards-body col">
        {cards.length > 0 && (
          <ul className="panel-group list surface">
            {cards.map((card) => (
              <CardRow key={card.id} card={card} lecture={lecture} course={course.id} />
            ))}
          </ul>
        )}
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
          <section className="cards-dropped col" aria-label="Left out">
            <h2 className="panel-h2">Left out</h2>
            <ul className="panel-group list surface">
              {dropped.map((d) => (
                <li key={`${d.concept}-${d.kind}-${d.front}`} className="cards-dropped-row">
                  <span className="chip">{d.kind === 'cloze' ? 'Gap' : 'Q&A'}</span>
                  <span className="cards-dropped-text col muted">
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
  const from = low === high ? `slide ${low}` : `slides ${low} to ${high}`
  return `${plural(cards.length, 'card')} from ${from}`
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
  const cloze = card.slots.kind === 'cloze'
  return (
    <li className="cards-row">
      <span className="cards-side col">
        <SlideThumb course={course} lecture={lecture.number} slide={card.slide} />
        <span className="chip">{card.own ? 'Yours' : cloze ? 'Gap' : 'Q&A'}</span>
      </span>
      <span className="cards-text col flex1">
        {!cloze && <Tex as="b" className="cards-front" html={f.Front ?? ''} />}
        <Tex
          as="span"
          className="cards-back"
          html={
            cloze
              ? (f.Text ?? '').replace(/\{\{c\d+::(.*?)\}\}/g, '<mark>$1</mark>')
              : (f.Back ?? '')
          }
        />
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
