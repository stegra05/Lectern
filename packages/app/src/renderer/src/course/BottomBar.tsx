import type { ReactNode } from 'react'
import {
  cardCount,
  conceptCount,
  currentPhase,
  stageOf,
  unsentCount,
  useStore,
  type Panel,
} from '../store.ts'
import { noun, plural, two } from '../lecture.ts'
import { Icon } from '../ui/Icon.tsx'
import { subdeckCount } from './subdecks.ts'
import { PHASE_NOW, timeLeft, useTick } from './panels/RunPanel.tsx'

export function estimateText(credits: number): string {
  if (credits <= 0) return 'No credits'
  if (credits <= 5) return 'Under 5 credits'
  return `About ${plural(credits, 'credit')}`
}

export function BottomBar() {
  const account = useStore((s) => s.account)
  const course = useStore((s) => s.course)
  const run = useStore((s) => s.run)
  const failure = useStore((s) => s.failure)
  const addProblem = useStore((s) => s.addProblem)
  const estimate = useStore((s) => s.estimate)
  const panel = useStore((s) => s.panel)
  const build = useStore((s) => s.build)
  const sending = useStore((s) => s.sending)
  const adding = useStore((s) => s.adding)
  const send = useStore((s) => s.send)
  const openPanel = useStore((s) => s.openPanel)
  const openDetails = useStore((s) => s.openDetails)
  const closePanel = useStore((s) => s.closePanel)
  useTick(run !== null)

  if (!course) return null
  const stage = stageOf(course, run)
  const fitting: Panel = { empty: 'details', setup: 'setup', running: 'run', ready: 'details' }[
    stage
  ] as Panel
  const pressed = fitting !== null && panel === fitting

  let status: ReactNode
  let action: ReactNode = null
  let aside: string | null = null

  if (adding === course.id) {
    status = (
      <Lines
        first="Looking at your files"
        second="I read the first pages of each to find the lectures and past exams."
      />
    )
  } else if (stage === 'empty') {
    status = (
      <Lines first="No lectures yet" second="Drop your lecture PDFs or the course folder here." />
    )
  } else if (stage === 'setup') {
    const lectures = course.pending.length
    const slides = course.pending.reduce((n, p) => n + p.slides, 0)
    const made = cardCount(course)
    status =
      made > 0 ? (
        <Lines
          first={`${plural(lectures, 'new lecture')} found, ${plural(slides, 'slide')}`}
          second={`${plural(made, 'card')} already made for ${plural(course.lectures.length, 'lecture')}.`}
        />
      ) : (
        <Lines
          first={`${plural(lectures, 'lecture')} found, ${plural(slides, 'slide')}`}
          second="Choose your goal, then make your cards."
        />
      )
    const shortBalance =
      account !== null &&
      account.creditsRemaining !== null &&
      estimate !== null &&
      (account.creditsRemaining <= 0 || estimate.credits > account.creditsRemaining)
    if (estimate) {
      aside =
        account?.creditsRemaining !== null && account?.creditsRemaining !== undefined
          ? `${estimateText(estimate.credits)} · ${account.creditsRemaining} left`
          : estimateText(estimate.credits)
    }
    const label = failure
      ? 'Try again'
      : made > 0
        ? `Make cards for ${plural(lectures, 'new lecture')}`
        : 'Make my cards'
    action = (
      <button
        type="button"
        className="btn btn-primary"
        disabled={shortBalance}
        onClick={() => void build()}
      >
        {label}
      </button>
    )
  } else if (stage === 'running' && run) {
    const phase = currentPhase(run)
    const write = run.phases.write
    const on = course.pending.find((p) => p.number === run.lecture)
    const first =
      phase === 'write' && write.done > 0
        ? on
          ? `Writing cards for ${two(on.number)} ${on.title}, ${write.done} so far`
          : `Writing your cards, ${write.done} so far`
        : phase
          ? PHASE_NOW[phase]
          : 'Getting ready'
    const left = timeLeft(run)
    status = (
      <Lines
        first={first}
        second={left ? `${left} left. Nothing to decide here.` : 'Nothing to decide here.'}
      />
    )
    action = (
      <button type="button" className="btn btn-primary" disabled>
        Working
      </button>
    )
  } else if (sending?.course === course.id) {
    const on = course.lectures.find((l) => l.number === sending.lecture)
    status = (
      <Lines
        first={`Sending to Anki, ${sending.done} of ${plural(sending.total, 'card')}`}
        second={on ? `${two(on.number)} ${on.title}. Keep Anki open.` : 'Keep Anki open.'}
      />
    )
  } else {
    const made = cardCount(course)
    const unsent = unsentCount(course)
    const concepts = conceptCount(course)
    const lectures = course.lectures.length
    const counts = (
      <>
        <b>{made}</b> {noun(made, 'card')} · <b>{concepts}</b> {noun(concepts, 'concept')} ·{' '}
        <b>{lectures}</b> {noun(lectures, 'lecture')}
      </>
    )
    if (unsent === 0) {
      const subdecks = subdeckCount(course.lectures)
      status = (
        <Lines
          first={
            <>
              <b>{made}</b> {made === 1 ? 'card is' : 'cards are'} in Anki, in <b>{subdecks}</b>{' '}
              {noun(subdecks, 'subdeck')}
            </>
          }
          second="Open Anki and study. Add the next lecture here when it arrives."
          counts
        />
      )
    } else {
      status =
        unsent === made ? (
          <Lines
            first={counts}
            second="Click a lecture to read its cards. They are not in Anki yet."
            counts
          />
        ) : (
          <Lines
            first={counts}
            second={`Nothing already in Anki changes. Your ${plural(made - unsent, 'card')} there keep their progress.`}
            counts
          />
        )
      action = (
        <button type="button" className="btn btn-primary" onClick={() => void send()}>
          {failure ? 'Try again' : `Send ${plural(unsent, 'card')} to Anki`}
        </button>
      )
    }
  }

  const shortBalance =
    stage === 'setup' &&
    account !== null &&
    account.creditsRemaining !== null &&
    estimate !== null &&
    (account.creditsRemaining <= 0 || estimate.credits > account.creditsRemaining)
  const problem =
    failure ??
    addProblem ??
    (shortBalance
      ? {
          message: 'Not enough credits left for this build.',
          fix: 'Ask Steffen for more pilot credits, or choose a lighter goal.',
        }
      : null)
  if (problem && stage !== 'running') {
    status = (
      <span className="bar-lines">
        <span className="bar-first bar-problem">
          <Icon name="warning" size={13} stroke={1.6} />
          <span className="bar-clip">{problem.message}</span>
        </span>
        <span className="bar-second">{problem.fix}</span>
      </span>
    )
  }

  return (
    <section className="bar material" aria-label="Status">
      <div className="bar-status" role="status">
        {status}
      </div>
      {fitting && (
        <button
          type="button"
          className="bar-details"
          aria-pressed={pressed}
          aria-controls="side-panel"
          onClick={() =>
            pressed ? closePanel() : fitting === 'details' ? openDetails() : openPanel(fitting)
          }
        >
          <Icon name="panel" size={14} stroke={1.4} />
          Details
        </button>
      )}
      {aside && <span className="bar-aside num">{aside}</span>}
      {action}
    </section>
  )
}

const Lines = ({
  first,
  second,
  counts,
}: {
  first: ReactNode
  second: string
  counts?: boolean
}) => (
  <span className="bar-lines">
    <span className={counts ? 'bar-first bar-counts num' : 'bar-first'}>
      <span className="bar-clip">{first}</span>
    </span>
    <span className="bar-second">{second}</span>
  </span>
)
