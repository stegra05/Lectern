import { useState } from 'react'
import { version } from '../../../../package.json'
import appIcon from '../assets/icon.svg'
import appIconDark from '../assets/icon-dark.svg'
import { plural } from '../lecture.ts'
import { useStore } from '../store.ts'
import { Icon } from '../ui/Icon.tsx'
import { TitleBar } from '../ui/TitleBar.tsx'

const PRIVACY_URL = 'https://lectern.stegra05.com/privacy/'

/** Account details, remaining pilot credits, privacy notice, sign out, deletion, and version. */
export function Settings() {
  const account = useStore((s) => s.account)
  const course = useStore((s) => s.course)
  const back = useStore((s) => s.back)
  const closeSettings = useStore((s) => s.closeSettings)
  const refreshAccount = useStore((s) => s.refreshAccount)
  const signOut = useStore((s) => s.signOut)
  const deleteAccount = useStore((s) => s.deleteAccount)

  const [refreshing, setRefreshing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<{ message: string; fix: string } | null>(null)

  if (!account) return null

  async function onRefresh() {
    if (refreshing) return
    setRefreshing(true)
    await refreshAccount()
    setRefreshing(false)
  }

  async function onDelete() {
    if (busy) return
    setBusy(true)
    setDeleteError(null)
    const result = await deleteAccount()
    if (!result.ok) {
      setBusy(false)
      setDeleteError({ message: result.message, fix: result.fix })
    }
  }

  const allowanceText = account.offline
    ? 'Offline'
    : account.suspended
      ? 'Paused'
      : account.creditsRemaining !== null && account.creditsInitial !== null
        ? `${plural(account.creditsRemaining, 'credit')} of ${account.creditsInitial} left`
        : 'Signed out'

  return (
    <div className="set">
      <TitleBar
        left={
          <button type="button" className="set-back" onClick={closeSettings}>
            <Icon name="chevronLeft" size={13} stroke={1.8} />
            <span>{back === 'course' && course ? course.name : 'Courses'}</span>
          </button>
        }
        centre={<span className="set-window-title">Settings</span>}
      />
      <main className="set-main">
        <header className="set-head">
          <h1 className="t-title">Your account</h1>
          <p className="t-secondary">
            Lectern sends your slides through its server to OpenAI using your pilot allowance.
          </p>
        </header>

        <div className="set-group set-rows">
          <div className="set-row">
            <span>Email</span>
            <span className="t-secondary">{account.email ?? 'Not signed in'}</span>
          </div>
          <div className="set-row set-row-rule">
            <span>Allowance</span>
            <span className="set-row-end">
              <span className="num">{allowanceText}</span>
              <button
                type="button"
                className="btn btn-quiet btn-accent"
                disabled={refreshing}
                onClick={() => void onRefresh()}
              >
                {refreshing ? 'Refreshing' : 'Refresh'}
              </button>
            </span>
          </div>
          <div className="set-row set-row-rule">
            <span>Privacy</span>
            <a className="entry-link" href={PRIVACY_URL} target="_blank" rel="noreferrer">
              Privacy policy
            </a>
          </div>
        </div>

        <div className="set-group set-account-actions">
          <div className="set-row">
            <span>Session</span>
            <button type="button" className="btn" disabled={busy} onClick={() => void signOut()}>
              {account.signedIn || account.offline ? 'Sign out' : 'Sign in'}
            </button>
          </div>

          {!confirmDelete ? (
            <div className="set-row set-row-rule">
              <span>Account data</span>
              <button
                type="button"
                className="btn btn-quiet course-delete-action"
                disabled={busy || (!account.signedIn && !account.offline)}
                onClick={() => setConfirmDelete(true)}
              >
                Delete account
              </button>
            </div>
          ) : (
            <div
              className="set-delete-confirm set-row-rule"
              role="group"
              aria-labelledby="account-delete-ask"
            >
              <h2 id="account-delete-ask" className="panel-h2">
                Delete your Lectern account?
              </h2>
              <p className="t-secondary">
                This permanently deletes your email, sessions, credit balance, and usage records
                from the server. Your local courses and Anki decks stay untouched.
              </p>
              {deleteError && (
                <div className="set-key-failed" role="alert">
                  <Icon name="warning" size={14} stroke={1.6} />
                  <p>
                    <b>{deleteError.message}</b> {deleteError.fix}
                  </p>
                </div>
              )}
              <div className="course-delete-buttons">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDelete(false)
                    setDeleteError(null)
                  }}
                >
                  Keep account
                </button>
                <button
                  type="button"
                  className="btn course-delete-action"
                  disabled={busy}
                  onClick={() => void onDelete()}
                >
                  {busy ? 'Deleting' : 'Delete account permanently'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="set-group set-about">
          <picture>
            <source srcSet={appIconDark} media="(prefers-color-scheme: dark)" />
            <img src={appIcon} width={96} height={96} alt="" />
          </picture>
          <span className="t-heading">Lectern</span>
          <span className="t-secondary num">Version {version}</span>
        </div>
      </main>
    </div>
  )
}
