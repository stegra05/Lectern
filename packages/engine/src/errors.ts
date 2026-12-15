/** Student-facing errors with actionable fixes. */

export class EngineError extends Error {
  readonly fix: string
  constructor(message: string, fix: string) {
    super(message)
    this.fix = fix
  }
}

export class ProviderError extends EngineError {
  readonly reason:
    'key' | 'auth' | 'allowance' | 'credit' | 'limit' | 'connection' | 'rejected' | 'server'
  constructor(message: string, fix: string, reason: ProviderError['reason']) {
    super(message, fix)
    this.reason = reason
  }
}

export const ankiNotOpen = () =>
  new EngineError(
    'Anki is not open.',
    'Open Anki and wait until you see your decks, then try again. If Anki is open, restart it once so the AnkiConnect add-on starts.',
  )

export type Unreadable = 'password' | 'damaged'

export class UnreadablePdf extends Error {
  readonly why: Unreadable
  constructor(why: Unreadable) {
    super(why === 'password' ? 'The PDF is protected by a password.' : 'The PDF is damaged.')
    this.why = why
  }
}

export async function orUnreadable<T extends object>(read: Promise<T>): Promise<T | Unreadable> {
  try {
    return await read
  } catch (error) {
    if (error instanceof UnreadablePdf) return error.why
    throw error
  }
}

export const cannotRead = (file: string, why: Unreadable) =>
  why === 'password'
    ? new EngineError(
        `${file} is protected by a password, so Lectern cannot read it.`,
        'Save a copy without the password, then add that copy.',
      )
    : new EngineError(
        `${file} is damaged, so Lectern cannot read it.`,
        'Download or export the file again, then add the new copy.',
      )

const noPermission = (where: string) =>
  new EngineError(
    `Lectern is not allowed to change ${where}.`,
    'Give yourself access to that folder, or move the course to a folder you own.',
  )

const FILE_FAILURES: Record<string, (where: string) => EngineError> = {
  EACCES: noPermission,
  EPERM: noPermission,
  EROFS: (where) =>
    new EngineError(
      `${where} is read-only, so Lectern cannot save to it.`,
      'Move the course to a folder you can edit, for example inside Documents.',
    ),
  ENOSPC: (where) =>
    new EngineError(
      `The disk is full, so Lectern could not save to ${where}.`,
      'Free some space on the disk, then try again.',
    ),
  ENOENT: (where) =>
    new EngineError(
      `Lectern cannot find ${where}.`,
      'Check that the course folder was not moved, renamed or deleted, then open the course again.',
    ),
}

export function fileFailure(error: unknown): EngineError | undefined {
  if (!(error instanceof Error)) return undefined
  const { code, path } = error as { code?: unknown; path?: unknown }
  return typeof code === 'string'
    ? FILE_FAILURES[code]?.(typeof path === 'string' ? path : 'its folder')
    : undefined
}
