import type { ElectronAPI } from '@shared/types'

/**
 * Electron prefixes errors thrown by an ipcMain handler with
 * "Error invoking remote method '<channel>': <ErrorName>: ". Strip that so
 * the message can be shown to the user as is.
 */
export function cleanIpcMessage(message: string): string {
  return message
    .replace(/^Error invoking remote method '[^']*': /, '')
    .replace(/^(?:[A-Za-z]*Error: )+/, '')
}

/** Human-readable message for anything caught in a `catch`. */
export function errorMessage(e: unknown): string {
  return cleanIpcMessage(e instanceof Error ? e.message : String(e))
}

/** Typed shortcut for `window.electronAPI.invoke` (see IpcInvokeMap). */
export const ipc: ElectronAPI['invoke'] = (channel, ...args) =>
  window.electronAPI.invoke(channel, ...args)
