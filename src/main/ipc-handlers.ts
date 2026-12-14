/**
 * ipc-handlers.ts — Register all ipcMain.handle() handlers.
 * Call registerIpcHandlers() once from main/index.ts after app.whenReady().
 *
 * Security model: the renderer is untrusted. Every handler
 *  - only answers the main frame of the app window,
 *  - validates each argument (see validate.ts),
 *  - never takes a filesystem path on trust: paths either resolve inside the
 *    notebook data directory or were returned by a native dialog during this
 *    session.
 */

import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, readFileSync, statSync } from 'fs'
import { basename } from 'path'
import type { IpcInvokeChannel, IpcRequest, IpcResponse, PageMeta, StrokeFile } from '../shared/types.js'
import { IPC } from '../shared/types.js'
import {
  createFolder, getFolders, updateFolder, deleteFolder, folderExists,
  createNotebook, getNotebooks, notebookExists, deleteNotebook, moveNotebookToFolder, getNotebookCategories,
  createPage, getPages, deletePage, reorderPages, updatePagePaths, pageExists,
  saveOCRText, searchPages, batch,
} from './db.js'
import {
  saveStrokeData, loadStrokeData, saveThumbnail, importPDF, importImage, saveImageFromBuffer,
  deleteNotebookFiles, deletePageFiles, ensureNotebookDirs, isInsideDataDir, fileExt, IMAGE_EXTS,
} from './file-manager.js'
import { showOpenPDFDialog, showSavePDFDialog, showOpenImageDialog } from './dialogs.js'
import { atomicWriteFileSync } from './atomic-write.js'
import {
  asObject, asId, asNullableId, asName, asString, asColor, asTemplate, asBytes,
  asStrokes, asImages, asPageMetadata, ValidationError,
  MAX_NAME_LENGTH, MAX_OCR_TEXT_LENGTH, MAX_IMAGE_BYTES, MAX_PDF_BYTES,
} from './validate.js'

const A4_300DPI = { width: 2480, height: 3508 }
const MAX_THUMBNAIL_BASE64 = 4 * 1024 * 1024
const MAX_PAGES_PER_REORDER = 10_000

export interface IpcContext {
  /** The app window, used as dialog parent and to authenticate senders. */
  getWindow: () => BrowserWindow | null
  /** True for URLs the app itself is served from. */
  isTrustedUrl: (url: string) => boolean
}

const mimeForExt = (ext: string): string =>
  ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
  : ext === 'gif'  ? 'image/gif'
  : ext === 'webp' ? 'image/webp'
  : ext === 'bmp'  ? 'image/bmp'
  : 'image/png'

export function registerIpcHandlers(ctx: IpcContext): void {

  // Paths handed out by native dialogs. The renderer has to echo one of these
  // back to import or export a file; anything else is refused.
  const approvedPdfSources = new Set<string>()
  const approvedExportTargets = new Set<string>()

  function assertTrustedSender(event: IpcMainInvokeEvent): void {
    const win = ctx.getWindow()
    const frame = event.senderFrame
    if (
      !win || win.isDestroyed() ||
      event.sender !== win.webContents ||
      !frame || frame !== win.webContents.mainFrame ||
      !ctx.isTrustedUrl(frame.url)
    ) {
      throw new Error('IPC call from an untrusted sender')
    }
  }

  function handle<C extends IpcInvokeChannel>(
    channel: C,
    fn: (arg: IpcRequest<C>) => IpcResponse<C> | Promise<IpcResponse<C>>
  ): void {
    ipcMain.handle(channel, async (event, arg: unknown) => {
      assertTrustedSender(event)
      try {
        return await fn(arg as IpcRequest<C>)
      } catch (e) {
        if (!(e instanceof ValidationError)) console.error(`[InkNote] ${channel} failed:`, e)
        throw e
      }
    })
  }

  // ── Folders ────────────────────────────────────────────────────────────────

  handle(IPC.FOLDER_LIST, () => getFolders())

  handle(IPC.FOLDER_CREATE, (raw) => {
    const arg = asObject(raw)
    return createFolder({
      id:    randomUUID(),
      name:  asName(arg.name),
      color: arg.color === undefined ? '#6B7280' : asColor(arg.color),
    })
  })

  handle(IPC.FOLDER_UPDATE, (raw) => {
    const arg = asObject(raw)
    updateFolder(asId(arg.id), {
      name:  arg.name  === undefined ? undefined : asName(arg.name),
      color: arg.color === undefined ? undefined : asColor(arg.color),
    })
  })

  handle(IPC.FOLDER_DELETE, (raw) => deleteFolder(asId(asObject(raw).id)))

  // ── Notebooks ──────────────────────────────────────────────────────────────

  handle(IPC.NOTEBOOK_CREATE, (raw) => {
    const arg = asObject(raw)
    const folderId = asNullableId(arg.folderId, 'folderId')
    if (folderId && !folderExists(folderId)) throw new ValidationError('Invalid IPC argument: unknown folder')
    const subject = arg.subject === undefined || arg.subject === null
      ? null
      : asString(arg.subject, 'subject', MAX_NAME_LENGTH).trim() || null
    const nb = createNotebook({
      id:      randomUUID(),
      name:    asName(arg.name),
      subject,
      color:   arg.color === undefined ? '#1a1a2e' : asColor(arg.color),
      folderId,
    })
    ensureNotebookDirs(nb.id)
    return nb
  })

  handle(IPC.NOTEBOOK_LIST, () => getNotebooks())

  handle(IPC.NOTEBOOK_DELETE, (raw) => {
    const id = asId(asObject(raw).id)
    deleteNotebook(id)          // also deletes its pages
    deleteNotebookFiles(id)     // remove files from disk
  })

  handle(IPC.NOTEBOOK_MOVE_FOLDER, (raw) => {
    const arg = asObject(raw)
    const folderId = asNullableId(arg.folderId, 'folderId')
    if (folderId && !folderExists(folderId)) throw new ValidationError('Invalid IPC argument: unknown folder')
    moveNotebookToFolder(asId(arg.notebookId, 'notebookId'), folderId)
  })

  handle(IPC.NOTEBOOK_CATEGORIES, () => getNotebookCategories())

  // ── Pages ──────────────────────────────────────────────────────────────────

  handle(IPC.PAGE_CREATE, (raw) => {
    const arg = asObject(raw)
    const notebookId = asId(arg.notebookId, 'notebookId')
    if (!notebookExists(notebookId)) throw new ValidationError('Invalid IPC argument: unknown notebook')
    const template = arg.template === undefined ? 'blank' : asTemplate(arg.template)
    // PDF-backed pages are only ever created by the PDF import below
    if (template === 'pdf') throw new ValidationError('Invalid IPC argument: template')
    return createPage({ id: randomUUID(), notebookId, template, ...A4_300DPI })
  })

  handle(IPC.PAGE_LIST, (raw) => getPages(asId(asObject(raw).notebookId, 'notebookId')))

  handle(IPC.PAGE_LOAD, (raw) => {
    const arg = asObject(raw)
    return loadStrokeData(asId(arg.notebookId, 'notebookId'), asId(arg.pageId, 'pageId'))
  })

  handle(IPC.PAGE_SAVE_STROKES, (raw) => {
    const arg = asObject(raw)
    const notebookId = asId(arg.notebookId, 'notebookId')
    const pageId     = asId(arg.pageId, 'pageId')
    // A save can still be in flight when its page/notebook gets deleted —
    // don't resurrect the files (or the notebook directory) in that case.
    if (!pageExists(pageId, notebookId)) return
    const file: StrokeFile = {
      version:  2,
      pageId,
      strokes:  asStrokes(arg.strokes),
      images:   asImages(arg.images, isInsideDataDir),
      metadata: asPageMetadata(arg.metadata),
    }
    const path = saveStrokeData(notebookId, pageId, file)
    updatePagePaths(pageId, { strokeDataPath: path })
  })

  handle(IPC.PAGE_SAVE_THUMBNAIL, (raw) => {
    const arg = asObject(raw)
    const notebookId = asId(arg.notebookId, 'notebookId')
    const pageId     = asId(arg.pageId, 'pageId')
    const base64     = asString(arg.base64, 'thumbnail', MAX_THUMBNAIL_BASE64)
    if (!pageExists(pageId, notebookId)) return null
    const path = saveThumbnail(notebookId, pageId, base64)
    const updatedAt = updatePagePaths(pageId, { thumbnailPath: path }) ?? new Date().toISOString()
    return { thumbnailPath: path, updatedAt }
  })

  handle(IPC.PAGE_DELETE, (raw) => {
    const arg = asObject(raw)
    const notebookId = asId(arg.notebookId, 'notebookId')
    const pageId     = asId(arg.pageId, 'pageId')
    if (!pageExists(pageId, notebookId)) return
    deletePage(pageId)
    deletePageFiles(notebookId, pageId)
  })

  handle(IPC.PAGE_REORDER, (raw) => {
    const arg = asObject(raw)
    if (!Array.isArray(arg.pageIds) || arg.pageIds.length > MAX_PAGES_PER_REORDER) {
      throw new ValidationError('Invalid IPC argument: pageIds')
    }
    reorderPages(asId(arg.notebookId, 'notebookId'), arg.pageIds.map((id) => asId(id, 'pageId')))
  })

  // ── Images ─────────────────────────────────────────────────────────────────

  handle(IPC.IMAGE_IMPORT, async (raw) => {
    const notebookId = asId(asObject(raw).notebookId, 'notebookId')
    if (!notebookExists(notebookId)) throw new ValidationError('Invalid IPC argument: unknown notebook')
    // The source path comes straight from the dialog and never leaves main
    const sourcePath = await showOpenImageDialog(ctx.getWindow())
    if (!sourcePath) return null
    if (statSync(sourcePath).size > MAX_IMAGE_BYTES) throw new Error('La imagen es demasiado grande.')
    return { filePath: importImage(notebookId, sourcePath) }
  })

  handle(IPC.IMAGE_PASTE, (raw) => {
    const arg = asObject(raw)
    const notebookId = asId(arg.notebookId, 'notebookId')
    if (!notebookExists(notebookId)) throw new ValidationError('Invalid IPC argument: unknown notebook')
    const ext = asString(arg.ext, 'ext', 8).toLowerCase()
    if (!IMAGE_EXTS.has(ext)) throw new ValidationError('Invalid IPC argument: ext')
    return { filePath: saveImageFromBuffer(notebookId, asBytes(arg.bytes, 'image', MAX_IMAGE_BYTES), ext) }
  })

  handle(IPC.IMAGE_READ, (raw) => {
    const filePath = asObject(raw).filePath
    // Only serve image files from the app's own data directory
    if (!isInsideDataDir(filePath) || !IMAGE_EXTS.has(fileExt(filePath)) || !existsSync(filePath)) return null
    try {
      return `data:${mimeForExt(fileExt(filePath))};base64,${readFileSync(filePath).toString('base64')}`
    } catch (e) {
      console.error('[InkNote] image:read failed:', filePath, e)
      return null
    }
  })

  // ── PDF workflow ────────────────────────────────────────────────────────────

  handle(IPC.PDF_OPEN_DIALOG, async () => {
    const path = await showOpenPDFDialog(ctx.getWindow())
    if (path) approvedPdfSources.add(path)
    return path
  })

  handle(IPC.PDF_IMPORT_FULL, async (raw) => {
    const arg = asObject(raw)
    const sourcePath = asString(arg.sourcePath, 'sourcePath', 4096)
    const name = arg.name === undefined ? basename(sourcePath) : asName(arg.name)
    // Only a file the user just picked in the open dialog may be imported
    if (!approvedPdfSources.delete(sourcePath)) {
      throw new ValidationError('Invalid IPC argument: sourcePath was not chosen in the file dialog')
    }
    if (statSync(sourcePath).size > MAX_PDF_BYTES) throw new Error('El PDF es demasiado grande.')

    const { PDFDocument } = await import('pdf-lib')

    // Open the PDF with pdf-lib to get the page sizes.
    // ignoreEncryption: owner-password-protected PDFs are common and still
    // readable — we only need their page geometry here.
    const srcDoc = await PDFDocument.load(readFileSync(sourcePath), { ignoreEncryption: true })
    const srcPages = srcDoc.getPages()
    if (srcPages.length === 0) throw new Error('El PDF no tiene páginas.')

    const notebookId = randomUUID()
    try {
      // Copy PDF into notebook assets
      ensureNotebookDirs(notebookId)
      const pdfPath = importPDF(notebookId, sourcePath)

      // Notebook + one page per PDF page, persisted once
      return batch(() => {
        const nb = createNotebook({ id: notebookId, name, subject: null, color: '#3b82f6' })
        const pages: PageMeta[] = srcPages.map((pdfPage, i) => {
          const { width, height } = pdfPage.getSize()
          return createPage({
            id:           randomUUID(),
            notebookId,
            template:     'pdf',
            width:        Math.round(width),
            height:       Math.round(height),
            pdfPath,
            pdfPageIndex: i,
          })
        })
        return { notebook: nb, pages, pdfPath }
      })
    } catch (e) {
      deleteNotebookFiles(notebookId)
      throw e
    }
  })

  handle(IPC.PDF_READ_BYTES, (raw) => {
    const filePath = asObject(raw).filePath
    if (!isInsideDataDir(filePath) || fileExt(filePath) !== 'pdf') throw new Error('Ruta de PDF no permitida')
    return readFileSync(filePath)
  })

  handle(IPC.PDF_EXPORT_DIALOG, async (raw) => {
    const requested = asString(asObject(raw).defaultName, 'defaultName', MAX_NAME_LENGTH + 32)
    // Suggested file name only: strip directories and characters Windows rejects
    // eslint-disable-next-line no-control-regex
    const defaultName = basename(requested).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'cuaderno.pdf'
    const path = await showSavePDFDialog(ctx.getWindow(), defaultName)
    if (path) approvedExportTargets.add(path)
    return path
  })

  handle(IPC.PDF_EXPORT_SAVE, (raw) => {
    const arg = asObject(raw)
    const filePath = asString(arg.filePath, 'filePath', 4096)
    const bytes = asBytes(arg.bytes, 'pdf', MAX_PDF_BYTES)
    // Only write where the user just agreed to in the save dialog
    if (!approvedExportTargets.delete(filePath)) {
      throw new ValidationError('Invalid IPC argument: filePath was not chosen in the save dialog')
    }
    atomicWriteFileSync(filePath, bytes)
  })

  // ── OCR + Search ────────────────────────────────────────────────────────────

  handle(IPC.OCR_SAVE, (raw) => {
    const arg = asObject(raw)
    saveOCRText(asId(arg.pageId, 'pageId'), asString(arg.text, 'text', MAX_OCR_TEXT_LENGTH))
  })

  handle(IPC.SEARCH_QUERY, (raw) => searchPages(asString(asObject(raw).query, 'query', 500)))
}
