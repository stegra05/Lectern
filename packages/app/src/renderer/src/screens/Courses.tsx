import { useState } from 'react'
import type { CourseSummary } from '../../../shared/contract.ts'
import { lectureColour, plural, two } from '../lecture.ts'
import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { TitleBar } from '../ui/TitleBar.tsx'

export function LectureStrip({ lectures, pending }: { lectures: number[]; pending: number[] }) {
  const waiting = new Set(pending)
  const all = [...lectures, ...pending].sort((a, b) => a - b)
  const shown = all.slice(0, 12)
  const rest = all.length - shown.length
  return (
    <div className="lec-strip" aria-hidden="true">
      {shown.map((number) => {
        const open = waiting.has(number)
        return (
          <span
            key={number}
            className={open ? 'lec-chip lec-chip-open num' : 'lec-chip num'}
            style={open ? undefined : { background: lectureColour(number) }}
          >
            {two(number)}
          </span>
        )
      })}
      {rest > 0 && <span className="lec-chip lec-chip-rest num">+{rest}</span>}
    </div>
  )
}

export function Courses() {
  const courses = useStore((s) => s.courses)
  const failure = useStore((s) => s.failure)
  const openCourse = useStore((s) => s.openCourse)
  const openSettings = useStore((s) => s.openSettings)
  const [adding, setAdding] = useState(false)

  return (
    <div className="entry col">
      <TitleBar
        centre={<span className="entry-wintitle">Lectern</span>}
        right={
          <button
            type="button"
            className="icon-btn"
            aria-label="Settings"
            title="Settings"
            onClick={openSettings}
          >
            <Icon name="gear" size={15} stroke={1.4} />
          </button>
        }
      />
      <main className="entry-scroll">
        {courses.length === 0 ? (
          <div className="courses-first col">
            <LectureStrip lectures={[1, 2, 3]} pending={[]} />
            <h1 className="t-title">Start your first course</h1>
            <p className="t-secondary">
              A course is one lecture series, such as Analysis 2. It becomes one deck in Anki that
              grows over the semester: name it, then drop in the slides of each lecture.
            </p>
            {adding ? (
              <NewCourseField onDone={() => setAdding(false)} />
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
                New course
              </button>
            )}
            {failure && <FailureNote message={failure.message} fix={failure.fix} />}
          </div>
        ) : (
          <div className="courses col">
            <header className="courses-head">
              <div>
                <h1 className="t-title">Courses</h1>
                <p className="t-secondary">
                  Each course is one deck in Anki that grows over the semester.
                </p>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setAdding(true)}
                disabled={adding}
              >
                <Icon name="plus" size={12} stroke={1.8} />
                New course
              </button>
            </header>
            {failure && <FailureNote message={failure.message} fix={failure.fix} />}
            <ul className="courses-grid list">
              {courses.map((course) => (
                <li key={course.id}>
                  <button
                    type="button"
                    className="course-card col surface"
                    onClick={() => void openCourse(course.id)}
                  >
                    <LectureStrip lectures={course.built} pending={course.pending} />
                    <div>
                      <h2 className="t-heading course-name">{course.name}</h2>
                      <p className="muted num">{statusOf(course)}</p>
                    </div>
                  </button>
                </li>
              ))}
              {adding && (
                <li className="course-card col surface">
                  <LectureStrip lectures={[]} pending={[1]} />
                  <div>
                    <NewCourseField onDone={() => setAdding(false)} />
                  </div>
                </li>
              )}
            </ul>
          </div>
        )}
      </main>
    </div>
  )
}

function statusOf(course: CourseSummary): string {
  const done = course.built.length
  const waiting = course.pending.length
  if (done === 0 && waiting === 0) return 'No lectures yet'
  if (done === 0) return `${plural(waiting, 'lecture')} waiting for cards`
  const made = `${plural(done, 'lecture')} · ${plural(course.cards, 'card')}`
  return waiting === 0 ? made : `${made}, ${plural(waiting, 'lecture')} waiting`
}

function NewCourseField({ onDone }: { onDone: () => void }) {
  const createCourse = useStore((s) => s.createCourse)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  async function create() {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    await createCourse(trimmed)
    setBusy(false)
  }

  return (
    <div className="new-course col">
      <input
        className="field new-course-input"
        aria-label="Name of the new course"
        placeholder="Course name"
        value={name}
        autoFocus
        disabled={busy}
        spellCheck={false}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void create()
          if (event.key === 'Escape') onDone()
        }}
        onBlur={() => {
          if (!name.trim()) onDone()
        }}
      />
      <p className="t-caption">
        {busy ? 'Creating the course' : 'Enter to create, Escape to cancel'}
      </p>
    </div>
  )
}

function FailureNote({ message, fix }: { message: string; fix: string }) {
  return (
    <div className="entry-failure entry-failure-boxed surface" role="alert">
      <Icon name="warning" size={14} />
      <p>
        <b>{message}</b> {fix}
      </p>
    </div>
  )
}
