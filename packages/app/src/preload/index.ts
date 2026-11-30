import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { Bridge, Command, Event } from '../shared/contract.ts'

let nextRun = 0
const bridge: Bridge = {
  async run(command: Command, onEvent: (event: Event) => void) {
    const id = nextRun++
    let received = 0,
      expected = Infinity,
      allHere = () => {}
    const listener = (_: IpcRendererEvent, run: number, event: Event) => {
      if (run !== id) return
      onEvent(event)
      if (++received >= expected) allHere()
    }
    ipcRenderer.on('engine:event', listener)
    try {
      expected = (await ipcRenderer.invoke('engine:run', id, command)) as number
      if (received < expected) await new Promise<void>((resolve) => (allHere = resolve))
    } finally {
      ipcRenderer.off('engine:event', listener)
    }
  },
  settings: () => ipcRenderer.invoke('settings:get'),
  saveKey: (key: string) => ipcRenderer.invoke('key:save', key),
  platform: process.platform,
}
contextBridge.exposeInMainWorld('lectern', bridge)
