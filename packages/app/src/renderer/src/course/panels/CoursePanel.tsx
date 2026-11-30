import { useRef, useState, type ReactNode } from 'react'
import type { Goal, Unreadable } from '../../../../shared/contract.ts'
import { plural } from '../../lecture.ts'
import { fromInput } from '../../picked.ts'
import { cardCount, conceptCount, useStore } from '../../store.ts'
import { Segmented } from '../../ui/Segmented.tsx'

const CONSEQUENCE: Record<Goal, string> = {
  pass: 'What matters most: about one card for every two slides.',
  good: 'About one card per slide.',
  top: 'Everything worth learning: nearly two cards per slide.',
}
const UNREADABLE: Record<Unreadable, string> = {
  password:
    'This file cannot be read: it is protected by a password. Add a copy without the password.',
  damaged: 'This file cannot be read: it is damaged. Download or export it again and add that.',
}
const nameOf = (path: string) =>
  path
    .split('/')
    .at(-1)!
    .replace(/\.pdf$/i, '')

export function CoursePanel({ close }: { close: ReactNode }) {
  const course = useStore((s) => s.course)
  const goal = useStore((s) => s.goal)
  const setGoal = useStore((s) => s.setGoal)
  const estimate = useStore((s) => s.estimate)
  const busy = useStore((s) => s.adding !== null)
  const addFiles = useStore((s) => s.addFiles)
  const removeFile = useStore((s) => s.removeFile)
  const deleteCourse = useStore((s) => s.deleteCourse)
  const [confirming, setConfirming] = useState(false)
  const pdfs = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  if (!course) return null

  const lectures = course.pending.filter((p) => !p.unreadable).length
  const unreadable = course.pending.some((p) => p.unreadable)
  const slides = course.pending.reduce((n, p) => n + p.slides, 0)
  const made = cardCount(course)
  const hasLectures = course.lectures.length > 0 || course.pending.length > 0
  const leftSlides = course.lectures.reduce((n, l) => n + l.leftOut.length, 0)
  const pick = (input: HTMLInputElement) => {
    const files = fromInput(input.files)
    input.value = ''
    void addFiles(files)
  }

  return (
    <>
      <div className="panel-head row">
        <div>
          <span className="panel-eyebrow">
            {course.pending.length > 0 ? 'Before your cards' : 'Course'}
          </span>
          <h1 className="panel-title">
            {course.pending.length > 0
              ? made > 0
                ? 'New lectures'
                : 'Your course'
              : 'Course details'}
          </h1>
        </div>
        {close}
      </div>
      <div className="panel-body col">
        {course.pending.length > 0 && (
          <section className="col gap-s">
            {lectures > 0 && (
              <>
                <p>
                  {made > 0
                    ? `I found ${plural(lectures, 'new lecture PDF')} and put ${lectures === 1 ? 'it' : 'them'} after your other lectures.`
                    : `I read your ${plural(lectures, 'lecture PDF')} and put ${lectures === 1 ? 'it' : 'them'} in course order.`}
                </p>
                <ul className="panel-group list surface">
                  <li className="row gap-s pad">
                    <span className="setup-count num">{lectures}</span>
                    <span>
                      <b>{lectures === 1 ? 'lecture' : 'lectures'}</b>
                      <span className="t-secondary">: {plural(slides, 'slide')}</span>
                    </span>
                  </li>
                </ul>
              </>
            )}
            <details className="setup-files" open={unreadable}>
              <summary>Lecture files</summary>
              <ul className="panel-group list surface">
                {course.pending.map((p) => (
                  <li key={p.file} className="col gap-xs pad">
                    <span className="setup-paper-name">{nameOf(p.file)}</span>
                    {p.unreadable && (
                      <span className="t-secondary">{UNREADABLE[p.unreadable]}</span>
                    )}
                    <div className="row wrap gap-xs">
                      <button
                        type="button"
                        className="btn btn-quiet btn-accent"
                        disabled={busy}
                        aria-label={`Take ${nameOf(p.file)} out of the course`}
                        onClick={() => void removeFile(p.file)}
                      >
                        Take out of the course
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="panel-note">
                Taking a file out leaves your own copy as it is. Add it again to bring it back.
              </p>
            </details>
          </section>
        )}
        {hasLectures && (
          <section className="col gap-s">
            <div className="row gap-s">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => pdfs.current?.click()}
              >
                Add PDFs
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => folder.current?.click()}
              >
                Add a folder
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
          </section>
        )}
        {course.lectures.length > 0 && (
          <section className="col gap-s panel-section-rule">
            <h2 className="panel-h2">Summary</h2>
            <p className="panel-note num">
              {plural(made, 'card')} across {plural(conceptCount(course), 'concept')} in{' '}
              {plural(course.lectures.length, 'lecture')}.
              {leftSlides > 0 && ` ${plural(leftSlides, 'slide')} had no testable facts.`}
            </p>
          </section>
        )}
        <section className="col gap-s panel-section-rule">
          <h2 id="goal-question" className="panel-h2 panel-h2-large">
            I am aiming for
          </h2>
          <Segmented<Goal>
            label="I am aiming for"
            large
            value={goal}
            onChange={(g) => void setGoal(g)}
            segments={[
              { value: 'pass', label: 'a pass' },
              { value: 'good', label: 'a good grade' },
              { value: 'top', label: 'a top grade' },
            ]}
          />
          <p className="panel-note">
            {CONSEQUENCE[goal]}
            {estimate
              ? ` About ${plural(estimate.cards, 'card')}.`
              : ' Lectures you add from now on follow this goal.'}
          </p>
        </section>
        <section className="col gap-s panel-section-rule">
          {confirming ? (
            <div className="col gap-s" role="group" aria-label={`Delete ${course.name}`}>
              <p className="panel-note">
                Delete {course.name} from Lectern? Cards already sent to Anki stay there.
              </p>
              <div className="row wrap gap-s">
                <button
                  type="button"
                  className="btn editor-remove"
                  onClick={() => void deleteCourse()}
                >
                  Delete {course.name}
                </button>
                <button type="button" className="btn" onClick={() => setConfirming(false)}>
                  Keep it
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                className="btn btn-quiet editor-remove"
                onClick={() => setConfirming(true)}
              >
                Delete course
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  )
}
