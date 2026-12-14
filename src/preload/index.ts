import { contextBridge, ipcRenderer } from 'electron'
import { IPC, IPC_INVOKE_CHANNELS } from '../shared/types'
import type { ElectronAPI } from '../shared/types'

// The renderer gets exactly three capabilities: call an allowlisted invoke
// channel, learn that the window is about to close, and confirm it may close.
// ipcRenderer itself is never exposed.

const invokeChannels = new Set<string>(IPC_INVOKE_CHANNELS)

const api: ElectronAPI = {
  platform: process.platform,

  invoke: (channel: string, ...args: unknown[]) => {
    if (!invokeChannels.has(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${String(channel)}`))
    }
    return ipcRenderer.invoke(channel, ...args)
  },

  onBeforeClose: (callback) => {
    const listener = () => callback()
    ipcRenderer.on(IPC.APP_BEFORE_CLOSE, listener)
    return () => { ipcRenderer.removeListener(IPC.APP_BEFORE_CLOSE, listener) }
  },

  confirmClose: () => ipcRenderer.send(IPC.APP_CLOSE_READY),
}

contextBridge.exposeInMainWorld('electronAPI', api)
