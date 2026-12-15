import { useState, type ReactNode } from 'react'
import { creditsFromUsd, type CourseView, type Goal } from '../../../../shared/contract.ts'
import { useStore } from '../../store.ts'
import { lectureColour, plural, two } from '../../lecture.ts'
import { Segmented } from '../../ui/Segmented.tsx'
import { DeleteCourse } from './DeleteCourse.tsx'

export function DetailsPanel({ close }: { close: ReactNode }) {
  const course = useStore((s) => s.course)
  const tab = useStore((s) => s.detailsTab)
  const openDetails = useStore((s) => s.openDetails)
  if (!course) return null

  return (
    <>
      <div className="panel-head details-head">
        <div className="details-tabs">
          <Segmented<'decisions' | 'statistics'>
            label="Course details"
            value={tab}
            onChange={openDetails}
            segments={[
              { value: 'decisions', label: 'Decisions' },
              { value: 'statistics', label: 'Statistics' },
            ]}
          />
        </div>
        {close}
      </div>
      <div className="panel-body">
        {tab === 'decisions' ? <Decisions course={course} /> : <Statistics course={course} />}
        <DeleteCourse />
      </div>
    </>
  )
}

function CourseNameSection({ name, sent }: { name: string; sent: boolean }) {
  const renameCourse = useStore((s) => s.renameCourse)
  const [draft, setDraft] = useState(name)
  const [busy, setBusy] = useState(false)
  const trimmed = draft.trim()
  const changed = trimmed !== '' && trimmed !== name

  async function save() {
    if (!changed || busy) return
    setBusy(true)
    await renameCourse(trimmed)
    setBusy(false)
  }

  return (
    <section className="panel-section">
      <h2 className="panel-h2 panel-h2-large">Course name</h2>
      <div className="course-rename-row">
        <input
          className="field"
          aria-label="Course name"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save()
            else if (e.key === 'Escape' && draft !== name) {
              e.stopPropagation()
              setDraft(name)
            }
          }}
        />
        <button
          type="button"
          className="btn"
          disabled={!changed || busy}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
      {sent && <p className="panel-note">Its deck in Anki keeps its name.</p>}
    </section>
  )
}

function GoalSection() {
  const goal = useStore((s) => s.goal)
  const setGoal = useStore((s) => s.setGoal)
  return (
    <section className="panel-section setup-goal">
      <h2 className="panel-h2 panel-h2-large">I am aiming for</h2>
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
        Lectures you add from now on follow this goal. Cards already made stay as they are.
      </p>
    </section>
  )
}

function Decisions({ course }: { course: CourseView }) {
  const sent = course.lectures.some((l) => l.sent > 0)
  return (
    <>
      <CourseNameSection key={`${course.id}:${course.name}`} name={course.name} sent={sent} />
      <GoalSection />
      {course.decisions.length > 0 && (
        <section className="panel-section panel-section-rule">
          <h2 className="panel-h2 panel-h2-large">What I decided</h2>
          <ol className="panel-group">
            {course.decisions.map((d, i) => (
              <li key={i} className="details-decision">
                <span className="details-index num" aria-hidden="true">
                  {i + 1}
                </span>
                <span>{d.text}</span>
                {d.lecture !== null && (
                  <span className="lec-chip" style={{ background: lectureColour(d.lecture) }}>
                    {two(d.lecture)}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  )
}

function Statistics({ course }: { course: CourseView }) {
  const lectures = course.lectures
  const reasons = new Map<string, number>()
  for (const l of lectures)
    for (const o of l.leftOut) reasons.set(o.reason, (reasons.get(o.reason) ?? 0) + 1)
  const leftOut = [...reasons].sort((a, b) => b[1] - a[1])
  const leftSlides = lectures.reduce((n, l) => n + l.leftOut.length, 0)
  const allSlides = lectures.reduce((n, l) => n + l.slides, 0)
  const dropped = lectures.reduce((n, l) => n + l.dropped.length, 0)
  const credits = creditsFromUsd(course.runs.reduce((n, r) => n + r.costUsd, 0))

  return (
    <>
      {(leftOut.length > 0 || dropped > 0) && (
        <section className="panel-section" aria-label="Left out, and why">
          <div className="panel-section-head">
            <h2 className="panel-h2">Left out, and why</h2>
            {allSlides > 0 && (
              <span className="panel-note num">
                {leftSlides} of {plural(allSlides, 'slide')}
              </span>
            )}
          </div>
          <ul className="stats-left">
            {leftOut.map(([reason, count]) => (
              <li key={reason}>
                <b className="num">{count}</b>
                <span>{reason}</span>
              </li>
            ))}
            {dropped > 0 && (
              <li>
                <b className="num">{dropped}</b>
                <span>
                  {dropped === 1 ? 'Card' : 'Cards'}
                  <span className="t-secondary">
                    : did not pass the check, listed with their concept
                  </span>
                </span>
              </li>
            )}
          </ul>
        </section>
      )}
      {course.runs.length > 0 && (
        <section className="panel-section" aria-label="What it cost">
          <div className="panel-section-head">
            <h2 className="panel-h2">What it cost</h2>
            <span className="panel-note">from your allowance</span>
          </div>
          <p className="stats-figure num">{plural(credits, 'credit')}</p>
        </section>
      )}
    </>
  )
}
