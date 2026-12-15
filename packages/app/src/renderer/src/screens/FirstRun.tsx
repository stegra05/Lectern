import { useState, type FormEvent } from 'react'
import type { Failure } from '../store.ts'
import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { TitleBar } from '../ui/TitleBar.tsx'
import { MiniTrack } from './Courses.tsx'

/** The emblem above the welcome: a course of five lectures, the shape every course takes. */
const EMBLEM = [1, 2, 3, 4, 5]
const PRIVACY_URL = 'https://lectern.stegra05.com/privacy/'

/** Shown once, while signed out: what Lectern does, then email + invite code + 6-digit OTP. */
export function FirstRun() {
  const requestCode = useStore((s) => s.requestCode)
  const verifyCode = useStore((s) => s.verifyCode)
  const openCourses = useStore((s) => s.openCourses)
  const startFailure = useStore((s) => s.failure)

  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(startFailure)

  async function sendCode(event?: FormEvent) {
    event?.preventDefault()
    if (!email.trim() || busy) return
    setBusy(true)
    setFailure(null)
    const result = await requestCode(email, inviteCode)
    setBusy(false)
    if (result.ok) {
      setStep('code')
      return
    }
    setFailure({ message: result.message, fix: result.fix })
  }

  async function confirmCode(event: FormEvent) {
    event.preventDefault()
    if (!code.trim() || busy) return
    setBusy(true)
    setFailure(null)
    const result = await verifyCode(email, code, inviteCode)
    if (result.ok) {
      await openCourses()
      return
    }
    setBusy(false)
    setFailure({ message: result.message, fix: result.fix })
  }

  return (
    <div className="entry">
      <TitleBar centre={<span className="entry-wintitle">Lectern</span>} />
      <main className="entry-scroll">
        <div className="first-wrap">
          {step === 'email' ? (
            <form className="first" onSubmit={(event) => void sendCode(event)} noValidate>
              <div className="first-emblem">
                <MiniTrack lectures={EMBLEM} pending={[]} perRow={5} animate />
              </div>
              <h1 className="t-title">Welcome to Lectern</h1>
              <p className="first-lede">
                State your goal for a course once. Lectern turns your lecture slides into one Anki
                deck for it, with every card checked against the slides, so you can trust it without
                reading every card.
              </p>

              <section className="first-section">
                <label htmlFor="first-email" className="entry-label">
                  Email address
                </label>
                <div className="group">
                  <div className="first-key">
                    <input
                      id="first-email"
                      className="first-key-input"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@tum.de"
                      spellCheck={false}
                      autoComplete="email"
                      autoFocus
                      readOnly={busy}
                      aria-invalid={failure !== null}
                    />
                  </div>
                </div>

                <label htmlFor="first-invite" className="entry-label first-sublabel">
                  Pilot invite code
                </label>
                <div className="group">
                  <div className="first-key">
                    <Icon name="key" size={14} />
                    <input
                      id="first-invite"
                      className="first-key-input mono"
                      type="text"
                      value={inviteCode}
                      onChange={(event) => setInviteCode(event.target.value)}
                      placeholder="LECTERN-XXXX-XXXX"
                      spellCheck={false}
                      autoComplete="off"
                      readOnly={busy}
                    />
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
                  <p className="entry-note">
                    New pilot accounts need an invite code. Already signed up before? Leave the
                    invite blank.{' '}
                    <a className="entry-link" href={PRIVACY_URL} target="_blank" rel="noreferrer">
                      Privacy policy
                    </a>
                  </p>
                )}
              </section>

              <div className="first-actions">
                {busy && (
                  <span className="first-busy" role="status">
                    <span className="entry-spinner" aria-hidden="true" />
                    Sending sign-in code
                  </span>
                )}
                <button type="submit" className="btn btn-primary" disabled={busy || !email.trim()}>
                  Send sign-in code
                </button>
              </div>
            </form>
          ) : (
            <form className="first" onSubmit={(event) => void confirmCode(event)} noValidate>
              <div className="first-emblem">
                <MiniTrack lectures={EMBLEM} pending={[]} perRow={5} animate />
              </div>
              <h1 className="t-title">Check your email</h1>
              <p className="first-lede">
                We sent a 6-digit code to <b>{email.trim().toLowerCase()}</b>. It expires in 10
                minutes.
              </p>

              <section className="first-section">
                <label htmlFor="first-code" className="entry-label">
                  6-digit code
                </label>
                <div className="group">
                  <div className="first-key">
                    <input
                      id="first-code"
                      className="first-key-input mono"
                      type="text"
                      inputMode="numeric"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      placeholder="123456"
                      spellCheck={false}
                      autoComplete="one-time-code"
                      autoFocus
                      readOnly={busy}
                      aria-invalid={failure !== null}
                    />
                  </div>
                </div>

                {failure && (
                  <div id="first-failure" className="entry-failure" role="alert">
                    <Icon name="warning" size={14} />
                    <p>
                      <b>{failure.message}</b> {failure.fix}
                    </p>
                  </div>
                )}
              </section>

              <div className="first-actions first-actions-split">
                <div className="first-secondary-actions">
                  <button
                    type="button"
                    className="btn btn-quiet btn-accent"
                    disabled={busy}
                    onClick={() => {
                      setStep('email')
                      setCode('')
                      setFailure(null)
                    }}
                  >
                    Use another email
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet btn-accent"
                    disabled={busy}
                    onClick={() => void sendCode()}
                  >
                    Send a new code
                  </button>
                </div>
                <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
                  {busy ? 'Signing in' : 'Sign in'}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  )
}
