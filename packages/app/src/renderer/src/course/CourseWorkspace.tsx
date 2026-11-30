import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import type { Lecture, Pending, Phase } from '../../../shared/contract.ts'
import { lectureColour, plural, two } from '../lecture.ts'
import { fromInput, type Picked } from '../picked.ts'
import { currentPhase, searchCards, useStore, type CardFilter } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { Tex } from '../ui/Tex.tsx'
import { SlideThumb } from './SlideThumb.tsx'

type Stop = { kind: 'lecture'; lecture: Lecture } | { kind: 'pending'; pending: Pending }
const NOW: Record<Phase, string> = {
  read: 'Reading now',
  map: 'Finding its topics',
  write: 'Writing its cards',
  check: 'Checking its cards',
}
const FILTERS: { id: CardFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unsent', label: 'Not in Anki' },
  { id: 'qa', label: 'Q&A' },
  { id: 'cloze', label: 'Gap' },
  { id: 'own', label: 'Yours' },
]

export function CourseWorkspace() {
  const course = useStore((s) => s.course)
  const view = useStore((s) => s.view)
  const panelOpen = useStore((s) => s.panel !== null)
  const openLecture = useStore((s) => s.openLecture)
  const selectTopic = useStore((s) => s.selectTopic)
  const selectConcept = useStore((s) => s.selectConcept)
  const showCourse = useStore((s) => s.showCourse)
  const addFiles = useStore((s) => s.addFiles)
  const run = useStore((s) => s.run)
  const query = useStore((s) => s.query)
  const filter = useStore((s) => s.filter)
  const setQuery = useStore((s) => s.setQuery)
  const setFilter = useStore((s) => s.setFilter)
  const openSearchCard = useStore((s) => s.openSearchCard)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const stops: Stop[] = useMemo(() => {
    if (!course) return []
    return [
      ...course.lectures.map((lecture) => ({ kind: 'lecture' as const, lecture })),
      ...course.pending.map((pending) => ({ kind: 'pending' as const, pending })),
    ].sort(
      (a, b) =>
        (a.kind === 'lecture' ? a.lecture.number : a.pending.number) -
        (b.kind === 'lecture' ? b.lecture.number : b.pending.number),
    )
  }, [course])

  const matches = useMemo(
    () =>
      course && (query.trim() !== '' || filter !== 'all') ? searchCards(course, query, filter) : [],
    [course, query, filter],
  )

  if (!course) return null
  if (stops.length === 0) {
    return (
      <main className={panelOpen ? 'ws has-panel' : 'ws'}>
        <EmptyPrompt onFiles={(files) => void addFiles(files)} />
      </main>
    )
  }

  const phase = run && run.course === course.id ? currentPhase(run) : null
  const now = run?.lecture && phase ? { lecture: run.lecture, phase } : null
  const totalCards = course.lectures.reduce((sum, l) => sum + l.cards.length, 0)
  const sentCards = course.lectures.reduce((sum, l) => sum + l.sent, 0)
  const searching = query.trim() !== '' || filter !== 'all'
  const lecture =
    view.level === 'lecture' ? course.lectures.find((l) => l.number === view.lecture) : undefined
  const flagText =
    sentCards === 0
      ? 'Not sent yet'
      : sentCards === totalCards
        ? plural(sentCards, 'card')
        : `${sentCards} of ${plural(totalCards, 'card')}`

  return (
    <main className={panelOpen ? 'ws has-panel' : 'ws'} aria-label="Course workspace">
      <div className="ws-toolbar row">
        <label className="ws-search row surface">
          <Icon name="search" size={14} />
          <input
            ref={searchRef}
            type="search"
            aria-label="Search cards"
            placeholder="Search cards, concepts, lectures (⌘K)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
            }}
          />
        </label>
        {totalCards > 0 && (
          <div className="ws-filters" role="group" aria-label="Filter cards">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={filter === f.id ? 'ws-filter is-on' : 'ws-filter'}
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {searching ? (
        <section className="ws-results col" aria-label="Search results">
          <p className="panel-note">
            {matches.length === 0 ? 'No cards match.' : plural(matches.length, 'matching card')}
          </p>
          <ul className="ws-result-list col list">
            {matches.map(({ lecture: l, card }) => (
              <li key={card.id} className="ws-result-row surface">
                <span className="lec-chip num" style={{ background: lectureColour(l.number) }}>
                  {two(l.number)}
                </span>
                <SlideThumb course={course.id} lecture={l.number} slide={card.slide} />
                <div className="ws-result-text col flex1">
                  <div className="ws-result-meta">
                    <span className="t-label">{card.concept.name}</span>
                    {card.own && <span className="chip">Yours</span>}
                    {card.slots.kind === 'cloze' && <span className="chip">Gap</span>}
                  </div>
                  {card.slots.kind === 'qa' && (
                    <Tex as="b" className="cards-front" html={card.fields.Front ?? ''} />
                  )}
                  <Tex
                    as="span"
                    className="cards-back"
                    html={
                      card.slots.kind === 'cloze'
                        ? (card.fields.Text ?? '').replace(
                            /\{\{c\d+::(.*?)\}\}/g,
                            '<mark>$1</mark>',
                          )
                        : (card.fields.Back ?? '')
                    }
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-label={`Open card: ${card.slots.front}`}
                  onClick={() => void openSearchCard(l.number, card)}
                >
                  Edit
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : lecture ? (
        <section
          className="ws-lecture col"
          aria-label={`Lecture ${two(lecture.number)} ${lecture.title}`}
        >
          <div className="ws-lec-head row">
            <button type="button" className="btn" aria-label="Whole course" onClick={showCourse}>
              <Icon name="chevronLeft" size={12} stroke={1.8} />
              Whole course
            </button>
            <div className="ws-lec-title row flex1">
              <span className="lec-chip num" style={{ background: lectureColour(lecture.number) }}>
                {two(lecture.number)}
              </span>
              <div>
                <h1 className="t-heading">{lecture.title}</h1>
                <p className="t-caption num">{plural(lecture.cards.length, 'card')}</p>
              </div>
            </div>
            <div className="ws-lec-nav">
              {stops.map((s) =>
                s.kind === 'lecture' &&
                s.lecture.number !== lecture.number &&
                Math.abs(s.lecture.number - lecture.number) <= 1 ? (
                  <button
                    key={s.lecture.number}
                    type="button"
                    className="btn btn-quiet"
                    aria-label={`Go to lecture ${two(s.lecture.number)} ${s.lecture.title}`}
                    onClick={() => openLecture(s.lecture.number)}
                  >
                    {two(s.lecture.number)}
                  </button>
                ) : null,
              )}
            </div>
          </div>
          <div className="ws-topics">
            {lecture.topics.map((topic, ti) => {
              const topicSelected = view.level === 'lecture' && view.topic === ti
              return (
                <div key={topic.name} className="ws-topic-card col surface">
                  <button
                    type="button"
                    className={topicSelected ? 'ws-topic-btn is-selected' : 'ws-topic-btn'}
                    aria-pressed={topicSelected}
                    onClick={() => selectTopic(ti)}
                  >
                    {topic.name}
                  </button>
                  <ul className="ws-concepts col list">
                    {topic.concepts.map((c) => {
                      const selected = view.level === 'lecture' && view.concept === c.id
                      return (
                        <li key={c.id}>
                          <button
                            type="button"
                            className={selected ? 'ws-concept row is-selected' : 'ws-concept row'}
                            aria-label={`${c.name}, ${plural(c.cards, 'card')}`}
                            aria-pressed={selected}
                            style={{ '--lec': lectureColour(lecture.number) } as CSSProperties}
                            onClick={() => selectConcept(c.id)}
                          >
                            <span className="ws-concept-dot" aria-hidden="true" />
                            <span className="flex1">{c.name}</span>
                            <span className="ws-concept-count num">{c.cards}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )
            })}
          </div>
        </section>
      ) : (
        <section className="ws-grid" aria-label="Lectures">
          {stops.map((stop) => {
            if (stop.kind === 'pending') {
              const { number, title, slides } = stop.pending
              const active = now?.lecture === number ? now.phase : null
              return (
                <div
                  key={`p${number}`}
                  className={
                    active
                      ? 'ws-stop col surface is-pending is-now'
                      : 'ws-stop col surface is-pending'
                  }
                  role="img"
                  aria-label={
                    active
                      ? `Lecture ${two(number)} ${title}, ${NOW[active]}`
                      : `Lecture ${two(number)} ${title}, ${plural(slides, 'slide')}, no cards yet`
                  }
                >
                  <span className="ws-square is-pending num">{two(number)}</span>
                  <span className="ws-stop-title">{title}</span>
                  <span className="t-caption num">
                    {active ? NOW[active] : plural(slides, 'slide')}
                  </span>
                </div>
              )
            }
            const { number, title, cards, topics, sent } = stop.lecture
            const fresh = sentCards > 0 && sent < cards.length
            const caption = plural(cards.length, fresh ? 'new card' : 'card')
            return (
              <button
                key={`l${number}`}
                type="button"
                className="ws-stop col surface"
                aria-label={`Open lecture ${two(number)} ${title}, ${caption}${fresh ? ', ready to send' : ''}, ${plural(topics.length, 'topic')}`}
                onClick={() => openLecture(number)}
              >
                <span className="ws-square num" style={{ background: lectureColour(number) }}>
                  {two(number)}
                </span>
                <span className="ws-stop-title">{title}</span>
                <span className="t-caption num">{caption}</span>
                {topics.length > 0 && (
                  <span className="ws-stop-topics">{topics.map((t) => t.name).join(' · ')}</span>
                )}
              </button>
            )
          })}
          <div
            className={
              sentCards > 0 ? 'ws-stop col surface is-flag is-sent' : 'ws-stop col surface is-flag'
            }
            role="img"
            aria-label={`In Anki, ${flagText.charAt(0).toLowerCase()}${flagText.slice(1)}`}
          >
            <span className="ws-square is-flag">
              <Icon name="flag" size={16} stroke={1.6} />
            </span>
            <span className="ws-stop-title">In Anki</span>
            <span className="t-caption num">{flagText}</span>
          </div>
        </section>
      )}
    </main>
  )
}

function EmptyPrompt({ onFiles }: { onFiles: (files: Picked[]) => void }) {
  const pdfs = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const pick = (input: HTMLInputElement) => {
    const files = fromInput(input.files)
    input.value = ''
    onFiles(files)
  }
  return (
    <div className="ws-empty col">
      <h2 className="t-heading">Bring your lecture slides</h2>
      <p className="t-secondary">
        Drop the PDFs or the whole course folder anywhere on this window. Lectern adds your lectures
        in order, keeps past exams for cards, and shows anything left out.
      </p>
      <div className="ws-empty-actions">
        <button type="button" className="btn" onClick={() => pdfs.current?.click()}>
          Choose PDFs
        </button>
        <button type="button" className="btn" onClick={() => folder.current?.click()}>
          Choose a folder
        </button>
      </div>
      <input
        ref={pdfs}
        type="file"
        accept=".pdf"
        multiple
        hidden
        aria-label="Lecture PDFs"
        onChange={(e) => pick(e.target)}
      />
      <input
        ref={(i) => {
          folder.current = i
          i?.setAttribute('webkitdirectory', '')
        }}
        type="file"
        hidden
        aria-label="Folder of lecture PDFs"
        onChange={(e) => pick(e.target)}
      />
    </div>
  )
}
