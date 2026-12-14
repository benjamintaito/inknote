import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { createRequire } from 'module'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { initDb, closeDb } from './db.js'
import { initFileManager } from './file-manager.js'
import { registerIpcHandlers } from './ipc-handlers.js'
import { IPC } from '../shared/types.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

const DEV_SERVER_URL = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
const RENDERER_INDEX = join(__dirname, '../renderer/index.html')

let mainWindow: BrowserWindow | null = null

/**
 * True for the URL the app itself is served from: the Vite dev server in
 * development, a local file otherwise. Navigation is blocked, so in a packaged
 * build the only file ever loaded is the bundled index.html.
 */
function isAppUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (DEV_SERVER_URL) return parsed.origin === new URL(DEV_SERVER_URL).origin
    return parsed.protocol === 'file:'
  } catch {
    return false
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: true,
    backgroundColor: '#f8f8f8',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  mainWindow = win
  win.on('closed', () => { if (mainWindow === win) mainWindow = null })

  win.on('ready-to-show', () => win.show())

  // The app never opens secondary windows or external links
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Single-page app: block every navigation. This also covers a file dropped
  // on the window, which would otherwise replace the app (losing unsaved ink).
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())

  // Give the renderer a chance to flush pending auto-saves before closing.
  // Falls back to closing anyway if it doesn't answer (e.g. it crashed).
  let closeConfirmed = false
  let closeRequested = false
  win.on('close', (e) => {
    if (closeConfirmed) return
    e.preventDefault()
    if (closeRequested) return
    closeRequested = true

    const finish = () => {
      clearTimeout(timer)
      ipcMain.removeListener(IPC.APP_CLOSE_READY, onReady)
      closeConfirmed = true
      if (!win.isDestroyed()) win.close()
    }
    const onReady = (ev: Electron.IpcMainEvent) => {
      if (ev.sender === win.webContents) finish()
    }
    const timer = setTimeout(finish, 4000)
    ipcMain.on(IPC.APP_CLOSE_READY, onReady)
    win.webContents.send(IPC.APP_BEFORE_CLOSE)
  })

  if (DEV_SERVER_URL) {
    void win.loadURL(DEV_SERVER_URL)
  } else {
    void win.loadFile(RENDERER_INDEX)
  }
}

// The database lives in memory and is written back as a whole file, so two
// running instances would overwrite each other's changes. Allow only one.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(async () => {
    // Nothing in the app needs camera, microphone, location, notifications…
    // Only "copy to clipboard" (OCR panel) is allowed, and only for our page.
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write' && isAppUrl(webContents.getURL()))
    })
    session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
      permission === 'clipboard-sanitized-write' && isAppUrl(requestingOrigin)
    )

    // Init storage and IPC before creating the window so handlers are ready
    try {
      const userData = app.getPath('userData')
      initFileManager(join(userData, 'data', 'notebooks'))
      // sql.js needs its WASM binary: shipped via extraResources when packaged,
      // read from node_modules in development.
      const sqlJsDist = dirname(createRequire(import.meta.url).resolve('sql.js'))
      await initDb({
        dbPath: join(userData, 'inknote.db'),
        locateFile: (file) => (app.isPackaged ? join(process.resourcesPath, file) : join(sqlJsDist, file)),
      })
    } catch (e) {
      dialog.showErrorBox('InkNote', `No se pudo inicializar la base de datos:\n${e instanceof Error ? e.message : String(e)}`)
      app.quit()
      return
    }
    registerIpcHandlers({ getWindow: () => mainWindow, isTrustedUrl: isAppUrl })
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    try {
      closeDb()
    } catch (e) {
      console.error('[InkNote] Failed to write the database on quit:', e)
    }
  })
}
