/**
 * Declares `window.electronAPI`, the object the preload script exposes through
 * contextBridge (see src/preload/index.ts and the IPC contract in @shared/types).
 */

import type { ElectronAPI } from '@shared/types'

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
