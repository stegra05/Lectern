import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import { engineFor } from './engine.ts'
import { inAppWords } from './words.ts'
import { accountStore } from './settings.ts'

const env = app.isPackaged ? {} : process.env
if (env.LECTERN_DATA) app.setPath('userData', env.LECTERN_DATA)

const fake = env.LECTERN_FAKE === '1'
const fakeDelayMs = Number(env.LECTERN_FAKE_DELAY ?? 0)
const fakeCredits = env.LECTERN_FAKE_CREDITS ? Number(env.LECTERN_FAKE_CREDITS) : undefined
const courses = env.LECTERN_COURSES ?? join(app.getPath('userData'), 'courses')
const templates = app.isPackaged
  ? join(process.resourcesPath, 'anki')
  : join(app.getAppPath(), '../engine/anki')
const accounts = accountStore(app.getPath('userData'), fake, {
  proxyUrl: env.LECTERN_PROXY_URL,
  fakeCredits: Number.isFinite(fakeCredits) ? fakeCredits : undefined,
})
const icon = join(app.getAppPath(), 'resources/icon.png')
const running = new Map<AbortController, { type: unknown; ended: Promise<void> }>()
let quitting = false
let asking = false

const QUESTIONS = {
  build: {
    message: 'Lectern is still making your cards.',
    detail: 'The lectures finished so far are kept. Building again makes only the rest.',
  },
  send: {
    message: 'Lectern is still sending your cards to Anki.',
    detail: 'The cards already sent stay in Anki. The rest are sent next time.',
  },
}

async function stopAndQuit(): Promise<void> {
  const types = new Set([...running.values()].map((r) => r.type))
  const cut = types.has('build') ? 'build' : types.has('send') ? 'send' : null
  if (cut) {
    if (asking) return
    asking = true
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      ...QUESTIONS[cut],
      buttons: ['Keep going', 'Stop and quit'],
      defaultId: 0,
      cancelId: 0,
    })
    asking = false
    if (response === 0) return
  }
  quitting = true
  const ended = [...running.values()].map((r) => r.ended)
  for (const stop of running.keys()) stop.abort()
  await Promise.all(ended)
  app.quit()
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 900,
    minHeight: 600,
    useContentSize: true,
    show: false,
    title: 'Lectern',
    icon,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 12 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1C1C1E' : '#EFEFF2',
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs') },
  })
  if (env.LECTERN_SHOW !== '0') window.once('ready-to-show', () => window.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const devServer = env.ELECTRON_RENDERER_URL
  window.webContents.on('will-navigate', (navigation, url) => {
    if (!devServer || new URL(url).origin !== new URL(devServer).origin) navigation.preventDefault()
  })
  window.on('close', (closing) => {
    if (quitting || running.size === 0) return
    closing.preventDefault()
    if (process.platform === 'darwin') window.hide()
    else void stopAndQuit()
  })
  if (devServer) void window.loadURL(devServer)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function needsSignIn(command: unknown): boolean {
  if (!command || typeof command !== 'object') return false
  const cmd = command as { type?: unknown; to?: unknown }
  return cmd.type === 'build' || (cmd.type === 'add' && cmd.to === undefined)
}

ipcMain.handle('engine:run', async (event, id: number, command: unknown) => {
  const token = fake ? null : await accounts.token()
  if (!fake && !token && needsSignIn(command)) {
    if (!event.sender.isDestroyed()) {
      event.sender.send('engine:event', id, {
        type: 'failed',
        reason: 'auth',
        message: 'You are not signed in to Lectern.',
        fix: 'Sign in again in Settings, then try again.',
      })
      return 1
    }
    return 0
  }

  const engine = engineFor({
    courses,
    templates,
    token,
    proxyUrl: accounts.proxyUrl,
    fake,
    fakeDelayMs,
    notesFile: join(app.getPath('userData'), 'anki-notes.json'),
    ankiUrl: env.LECTERN_ANKI_URL,
  })
  let sent = 0
  const stop = new AbortController()
  const ended = engine.run(
    command,
    (engineEvent) => {
      if (event.sender.isDestroyed()) return
      event.sender.send('engine:event', id, inAppWords(engineEvent))
      sent++
    },
    stop.signal,
  )
  running.set(stop, { type: (command as { type?: unknown } | null)?.type, ended })
  try {
    await ended
  } finally {
    running.delete(stop)
  }
  return sent
})
ipcMain.handle('account:get', () => accounts.account())
ipcMain.handle('auth:request-code', (_, email: string, inviteCode?: string) =>
  accounts.requestCode(email, inviteCode),
)
ipcMain.handle('auth:verify-code', (_, email: string, code: string, inviteCode?: string) =>
  accounts.verifyCode(email, code, inviteCode),
)
ipcMain.handle('auth:sign-out', () => accounts.signOut())
ipcMain.handle('auth:delete-account', () => accounts.deleteAccount())

void app.whenReady().then(() => {
  if (!app.isPackaged) app.dock?.setIcon(icon)
  createWindow()
  app.on('activate', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (window) window.show()
    else createWindow()
  })
})

app.on('before-quit', (quit) => {
  if (quitting) return
  if (running.size === 0) {
    quitting = true
    return
  }
  quit.preventDefault()
  void stopAndQuit()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
