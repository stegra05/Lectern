import { useEffect, useState, type ReactNode } from 'react'
import type { Problem, Slots } from '../../../../shared/contract.ts'
import { lectureColour, two } from '../../lecture.ts'
import { useStore } from '../../store.ts'
import { Segmented } from '../../ui/Segmented.tsx'
import { Tex } from '../../ui/Tex.tsx'

const count = (text: string) => text.trim().split(/\s+/).filter(Boolean).length

function previewHtml(text: string, cloze: boolean): string {
  const esc = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;(\/?su[bp])&gt;/g, '<$1>')
  return cloze
    ? esc.replace(/\{\{c\d+::(.*?)\}\}/g, '<mark>$1</mark>')
    : esc.replace(/==([^=]+)==/g, '<mark>$1</mark>')
}

export function CardEditor({ close }: { close: ReactNode }) {
  const course = useStore((s) => s.course)
  const editor = useStore((s) => s.editor)
  const setEditor = useStore((s) => s.setEditor)
  const setEditorKind = useStore((s) => s.setEditorKind)
  const saveCard = useStore((s) => s.saveCard)
  const removeCard = useStore((s) => s.removeCard)
  const closeEditor = useStore((s) => s.closeEditor)
  const [removing, setRemoving] = useState(false)

  const from = editor ? (editor.card ?? 'new') : null
  useEffect(
    () => () => {
      if (document.activeElement === document.body)
        document.querySelector<HTMLElement>(`[data-return="${from}"]`)?.focus()
    },
    [from],
  )

  const lecture = course?.lectures.find((l) => l.number === editor?.lecture)
  if (!editor || !lecture) return null

  const { slots, limits, problems, busy } = editor
  const own = editor.card === null
  const concept = lecture.topics.flatMap((t) => t.concepts).find((c) => c.id === editor.concept)
  const inAnki = editor.card !== null && lecture.inAnki.includes(editor.card)
  const cloze = slots.kind === 'cloze'
  const set = (changes: Partial<Slots>) => setEditor({ slots: { ...slots, ...changes } })
  const about = (field: Problem['field']) => problems.filter((p) => p.field === field)

  return (
    <form
      className="editor col"
      onSubmit={(e) => {
        e.preventDefault()
        void saveCard()
      }}
    >
      <div className="cards-head col">
        <div className="cards-crumb row">
          <span className="lec-chip" style={{ background: lectureColour(lecture.number) }}>
            {two(lecture.number)}
          </span>
          <span className="cards-crumb-text clip flex1">
            {[lecture.title, concept?.name, own ? 'your own card' : cloze ? 'Gap' : 'Q&A']
              .filter(Boolean)
              .join(' · ')}
          </span>
          {close}
        </div>
        <h1 className="cards-title">{own ? 'Add your own card' : 'Edit this card'}</h1>
      </div>

      <div className="editor-body col">
        {own && (
          <>
            <div className="editor-field col">
              <label className="editor-label" htmlFor="editor-concept">
                <span>Concept</span>
              </label>
              <select
                id="editor-concept"
                className="field"
                autoFocus
                value={editor.concept}
                onChange={(e) => setEditor({ concept: e.target.value })}
              >
                {lecture.topics.map((topic) => (
                  <optgroup key={topic.name} label={topic.name}>
                    {topic.concepts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <div className="editor-field col">
              <span className="editor-label">Kind of card</span>
              <Segmented<'qa' | 'cloze'>
                label="Kind of card"
                value={slots.kind}
                onChange={(k) => void setEditorKind(k)}
                segments={[
                  { value: 'qa', label: 'Question and answer' },
                  { value: 'cloze', label: 'Fill in the gap' },
                ]}
              />
            </div>
          </>
        )}

        <div className="editor-field col">
          <label className="editor-label" htmlFor="editor-front">
            <span>{cloze ? 'Sentence' : 'Question'}</span>
            <Words now={count(slots.front)} limit={cloze ? limits.gapSentence : limits.front} />
          </label>
          <textarea
            id="editor-front"
            className="field"
            autoFocus={!own}
            rows={3}
            value={slots.front}
            onChange={(e) => set({ front: e.target.value })}
          />
          {cloze && <span className="panel-note">Hide words as {'{{c1::item}}'}.</span>}
          <Problems problems={about('front')} />
        </div>

        {!cloze && (
          <div className="editor-field col">
            <label className="editor-label" htmlFor="editor-answer">
              <span>Answer</span>
              <Words now={count(slots.back)} limit={limits.answer} />
            </label>
            <textarea
              id="editor-answer"
              className="field"
              rows={3}
              value={slots.back}
              onChange={(e) => set({ back: e.target.value })}
            />
            <span className="panel-note">
              Mark key words with ==term==. Math uses \( \) or \[ \].
            </span>
            <Problems problems={about('back')} />
          </div>
        )}

        <div className="editor-field col">
          <label className="editor-label" htmlFor="editor-extra">
            <span>Extra line, optional</span>
            <Words now={count(slots.extra)} limit={limits.extra} />
          </label>
          <input
            id="editor-extra"
            className="field"
            placeholder="Context that shows under the answer"
            value={slots.extra}
            onChange={(e) => set({ extra: e.target.value })}
          />
          <Problems problems={about('extra')} />
        </div>

        {!cloze && (
          <details className="editor-more col" open={Boolean(slots.code || slots.showSlide)}>
            <summary className="panel-note">Code &amp; slide options</summary>
            <div className="editor-field col">
              <label className="editor-label" htmlFor="editor-code">
                <span>Code listing, optional</span>
              </label>
              <textarea
                id="editor-code"
                className="field mono"
                rows={4}
                spellCheck={false}
                value={slots.code ?? ''}
                onChange={(e) => set({ code: e.target.value || undefined })}
              />
              <Problems problems={about('code')} />
            </div>
            <label className="editor-check row muted">
              <input
                type="checkbox"
                checked={Boolean(slots.showSlide)}
                onChange={(e) => set({ showSlide: e.target.checked || undefined })}
              />
              <span>Show slide image on back</span>
            </label>
          </details>
        )}

        {(slots.front.trim() || slots.back.trim()) && (
          <div className="editor-preview col surface" aria-label="Card preview">
            <span className="panel-eyebrow">Preview</span>
            {!cloze && (
              <Tex as="b" className="cards-front" html={previewHtml(slots.front, false)} />
            )}
            <Tex
              as="span"
              className="cards-back"
              html={previewHtml(cloze ? slots.front : slots.back, cloze)}
            />
          </div>
        )}

        <Problems problems={about('card')} />
        <p className="panel-note">
          {own
            ? 'Cards you add are marked as yours in Anki. Lectern never changes or removes them.'
            : inAnki
              ? 'This card is in Anki. Saving changes it there too, and it keeps its progress.'
              : 'Changes are free until you send. After that, Lectern never rewrites a card on its own.'}
        </p>
      </div>

      {removing ? (
        <div className="editor-foot" role="group" aria-label="Remove this card">
          <span className="editor-ask muted">
            {inAnki ? 'Remove it here and in Anki, with its progress?' : 'Remove this card?'}
          </span>
          <button type="button" className="btn" onClick={() => setRemoving(false)}>
            Keep
          </button>
          <button
            type="button"
            className="btn editor-remove"
            disabled={busy}
            onClick={() => void removeCard()}
          >
            Remove
          </button>
        </div>
      ) : (
        <div className="editor-foot">
          {!own && (
            <button
              type="button"
              className="btn btn-quiet editor-remove"
              onClick={() => setRemoving(true)}
            >
              Remove card
            </button>
          )}
          <button type="button" className="btn editor-cancel" onClick={closeEditor}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {own ? 'Add card' : 'Save card'}
          </button>
        </div>
      )}
    </form>
  )
}

const Words = ({ now, limit }: { now: number; limit: number }) => (
  <span className={now > limit ? 'editor-words is-over num' : 'num'}>
    {now} of {limit} words
  </span>
)

const Problems = ({ problems }: { problems: Problem[] }) =>
  problems.length === 0 ? null : (
    <span className="editor-problem muted" role="alert">
      {problems.map((p) => p.message).join(' ')}
    </span>
  )
