import { useState, type FormEvent } from 'react'
import type { Failure } from '../store.ts'
import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { TitleBar } from '../ui/TitleBar.tsx'
import { LectureStrip } from './Courses.tsx'

export function FirstRun() {
  const saveKey = useStore((s) => s.saveKey)
  const openCourses = useStore((s) => s.openCourses)
  const [key, setKey] = useState('')
  const [shown, setShown] = useState(false)
  const [checking, setChecking] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = key.trim()
    if (!trimmed || checking) return
    setChecking(true)
    setFailure(null)
    const result = await saveKey(trimmed)
    if (result.ok) {
      await openCourses()
      return
    }
    setChecking(false)
    setFailure({ message: result.message, fix: result.fix })
  }

  return (
    <div className="entry col">
      <TitleBar centre={<span className="entry-wintitle">Lectern</span>} />
      <main className="entry-scroll">
        <div className="first-wrap">
          <form className="first col" onSubmit={(event) => void submit(event)} noValidate>
            <LectureStrip lectures={[1, 2, 3, 4, 5]} pending={[]} />
            <h1 className="t-title">Welcome to Lectern</h1>
            <p className="first-lede">
              State your goal for a course once. Lectern turns your lecture slides into one Anki
              deck for it, with every card checked against the slides, so you can trust it without
              reading every card.
            </p>

            <section className="first-section col">
              <label htmlFor="first-key" className="entry-label">
                Your OpenAI key
              </label>
              <div className="surface">
                <div className="first-key row">
                  <Icon name="key" size={14} />
                  <input
                    id="first-key"
                    className="first-key-input mono"
                    type={shown ? 'text' : 'password'}
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                    placeholder="sk-..."
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                    readOnly={checking}
                    aria-invalid={failure !== null}
                    aria-describedby={failure ? 'first-failure' : 'first-key-help'}
                  />
                  <button
                    type="button"
                    className="btn btn-quiet btn-accent first-show"
                    onClick={() => setShown(!shown)}
                    aria-pressed={shown}
                  >
                    {shown ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
              {failure ? (
                <div id="first-failure" className="entry-failure" role="alert">
                  <Icon name="warning" size={14} />
                  <p>
                    <b>{failure.message}</b> {failure.fix}
                  </p>
                </div>
              ) : (
                <p id="first-key-help" className="entry-note">
                  Create an API key at <b className="mono">platform.openai.com</b> and paste it
                  here. It stays on this computer in protected storage.
                </p>
              )}
            </section>

            <div className="first-actions row">
              {checking && (
                <span className="first-busy row muted" role="status">
                  <span className="entry-spinner" aria-hidden="true" />
                  Checking the key with OpenAI
                </span>
              )}
              <button type="submit" className="btn btn-primary" disabled={checking || !key.trim()}>
                Continue
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  )
}
