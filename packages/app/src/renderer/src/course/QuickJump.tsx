import { useEffect, useMemo, useRef, useState } from 'react'
import { lectureColour, plural, two } from '../lecture.ts'
import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { roleName } from './panels/CardsPanel.tsx'

interface JumpEntry {
  key: string
  lecture: number
  concept?: string
  title: string
  sub: string
  haystack: string
}

export const stripHtml = (s: string) =>
  s
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{\{c\d+::(.*?)\}\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()

export function QuickJump({ onClose }: { onClose: () => void }) {
  const course = useStore((s) => s.course)
  const jumpTo = useStore((s) => s.jumpTo)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const clearRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const entries = useMemo<JumpEntry[]>(() => {
    if (!course) return []
    const out: JumpEntry[] = []
    for (const lec of course.lectures) {
      out.push({
        key: `l:${lec.number}`,
        lecture: lec.number,
        title: lec.title,
        sub: `Lecture ${two(lec.number)}, ${plural(lec.cards.length, 'card')}`,
        haystack: `${two(lec.number)} ${lec.title}`.toLowerCase(),
      })
      for (const topic of lec.topics) {
        for (const c of topic.concepts) {
          out.push({
            key: `c:${lec.number}:${c.id}`,
            lecture: lec.number,
            concept: c.id,
            title: c.name,
            sub: `${two(lec.number)} ${lec.title} · ${topic.name}`,
            haystack: `${c.name} ${topic.name} ${lec.title}`.toLowerCase(),
          })
        }
      }
      for (const card of lec.cards) {
        const front = stripHtml(card.fields.Front ?? card.fields.Text ?? '')
        const back = stripHtml(card.fields.Back ?? '')
        out.push({
          key: `k:${card.id}`,
          lecture: lec.number,
          concept: card.concept.id,
          title: front || card.concept.name,
          sub: `${two(lec.number)} ${card.concept.name} · ${roleName(card.fields.Role)}`,
          haystack:
            `${front} ${back} ${card.concept.name} ${roleName(card.fields.Role)}`.toLowerCase(),
        })
      }
    }
    return out
  }, [course])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q
      ? entries.filter((e) => e.haystack.includes(q))
      : entries.filter((e) => !e.key.startsWith('k:'))
    return list.slice(0, 30)
  }, [entries, query])

  const clamped = matches.length === 0 ? 0 : Math.min(active, matches.length - 1)

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>("[aria-selected='true']")
      ?.scrollIntoView({ block: 'nearest' })
  }, [clamped, matches.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const choose = (entry: JumpEntry | undefined) => {
    if (!entry) return
    jumpTo(entry.lecture, entry.concept)
    onClose()
  }

  return (
    <div className="jump-backdrop" role="presentation" onClick={onClose}>
      <div
        className="jump-dialog material"
        role="dialog"
        aria-modal="true"
        aria-label="Quick jump"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          e.preventDefault()
          if (query && document.activeElement === inputRef.current) clearRef.current?.focus()
          else inputRef.current?.focus()
        }}
      >
        <div className="jump-input-row">
          <Icon name="search" size={14} stroke={1.6} />
          <input
            ref={inputRef}
            className="jump-input"
            autoFocus
            aria-label="Search lectures, concepts and cards"
            aria-activedescendant={matches[clamped] ? `jump-option-${clamped}` : undefined}
            placeholder="Jump to a lecture, concept or card..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((i) => Math.min(matches.length - 1, i + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((i) => Math.max(0, i - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                choose(matches[clamped])
              }
            }}
          />
          {query && (
            <button
              ref={clearRef}
              type="button"
              className="icon-btn"
              aria-label="Clear search"
              onClick={() => {
                setQuery('')
                setActive(0)
                inputRef.current?.focus()
              }}
            >
              <Icon name="close" size={11} stroke={1.8} />
            </button>
          )}
        </div>
        {matches.length > 0 ? (
          <ul ref={listRef} className="jump-list" role="listbox" aria-label="Results">
            {matches.map((entry, i) => (
              <li key={entry.key} role="none">
                <button
                  id={`jump-option-${i}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === clamped}
                  className="jump-item"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(entry)}
                >
                  <span className="lec-chip" style={{ background: lectureColour(entry.lecture) }}>
                    {two(entry.lecture)}
                  </span>
                  <span className="jump-item-main">
                    <span className="jump-item-title">{entry.title}</span>
                    <span className="jump-item-sub">{entry.sub}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="jump-empty">No matching lectures, concepts or cards.</p>
        )}
      </div>
    </div>
  )
}
