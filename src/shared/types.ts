// ─── Images ───────────────────────────────────────────────────────────────────

export interface PageImage {
  id: string
  src: string              // absolute path to the asset file on disk
  x: number                // canvas-space top-left position
  y: number
  width: number            // current rendered size (may differ from original)
  height: number
  originalWidth: number    // natural image dimensions (for aspect-ratio reset)
  originalHeight: number
  rotation: number         // degrees clockwise (0 by default)
  opacity: number          // 0–1
  locked: boolean          // when true, move/resize are blocked
  zIndex: number           // stacking order among images (higher = on top)
}

// ─── Canvas / Ink ─────────────────────────────────────────────────────────────

export interface Point {
  x: number
  y: number
  pressure: number
  tiltX?: number
  tiltY?: number
  timestamp: number
}

export type ToolType = 'pen' | 'pencil' | 'fountain' | 'highlighter' | 'watercolor' | 'eraser'
export type PressureCurve = 'linear' | 'smooth' | 'firm'
export type PageTemplate = 'blank' | 'lined' | 'dotted' | 'grid' | 'pdf'

export interface Stroke {
  id: string
  points: Point[]
  tool: ToolType
  color: string
  baseWidth: number
  opacity: number
  pressureCurve: PressureCurve
  timestamp: number
}

export interface Viewport {
  scale: number
  offsetX: number
  offsetY: number
}

// ─── Stroke file format (page-{id}.json) ─────────────────────────────────────

export interface StrokeFile {
  version: number          // 1 = strokes only, 2 = strokes + images
  pageId: string
  strokes: Stroke[]
  images?: PageImage[]     // added in version 2
  metadata: {
    template: PageTemplate
    width: number
    height: number
  }
}

// ─── API types (IPC-safe: no Date objects, ISO strings instead) ───────────────

export interface FolderMeta {
  id: string
  name: string
  color: string
  sortOrder: number
  createdAt: string
}

export interface NotebookMeta {
  id: string
  name: string
  subject: string | null   // shown as "Categoría" in UI; kept as "subject" internally
  color: string
  folderId: string | null  // null = no folder
  createdAt: string        // ISO 8601
  updatedAt: string
}

export interface PageMeta {
  id: string
  notebookId: string
  pageOrder: number
  width: number
  height: number
  template: PageTemplate
  pdfPath: string | null
  pdfPageIndex: number | null  // 0-based page of pdfPath shown on this page
  strokeDataPath: string | null
  thumbnailPath: string | null
  createdAt: string
  updatedAt: string
}

// ─── IPC channel names (main ↔ renderer) ─────────────────────────────────────

export const IPC = {
  // Notebooks
  NOTEBOOK_LIST:        'notebook:list',
  NOTEBOOK_CREATE:      'notebook:create',
  NOTEBOOK_DELETE:      'notebook:delete',
  NOTEBOOK_CATEGORIES:  'notebook:categories',
  NOTEBOOK_MOVE_FOLDER: 'notebook:move-folder',

  // Folders
  FOLDER_LIST:   'folder:list',
  FOLDER_CREATE: 'folder:create',
  FOLDER_UPDATE: 'folder:update',
  FOLDER_DELETE: 'folder:delete',

  // Pages
  PAGE_LIST:           'page:list',
  PAGE_CREATE:         'page:create',
  PAGE_LOAD:           'page:load',
  PAGE_SAVE_STROKES:   'page:save-strokes',
  PAGE_SAVE_THUMBNAIL: 'page:save-thumbnail',
  PAGE_DELETE:         'page:delete',
  PAGE_REORDER:        'page:reorder',

  // Images
  IMAGE_IMPORT: 'image:import',   // open file dialog, copy to assets
  IMAGE_PASTE:  'image:paste',    // receive buffer from clipboard, save to assets
  IMAGE_READ:   'image:read',     // read image file → base64 data URL

  // PDF workflow
  PDF_OPEN_DIALOG:   'pdf:open-dialog',
  PDF_IMPORT_FULL:   'pdf:import-full',
  PDF_READ_BYTES:    'pdf:read-bytes',
  PDF_EXPORT_DIALOG: 'pdf:export-dialog',
  PDF_EXPORT_SAVE:   'pdf:export-save',

  // OCR + Search
  OCR_SAVE:     'ocr:save',
  SEARCH_QUERY: 'search:query',

  // Window lifecycle (send/on, not invoke): main asks the renderer to flush
  // unsaved work before the window closes, renderer answers when done.
  APP_BEFORE_CLOSE: 'app:before-close',
  APP_CLOSE_READY:  'app:close-ready',
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

export interface PDFImportResult {
  notebook: NotebookMeta
  pages: PageMeta[]
  pdfPath: string
}

export interface SearchResult {
  pageId: string
  notebookId: string
  notebookName: string
  pageOrder: number
  excerpt: string
}

// ─── Typed IPC contract ───────────────────────────────────────────────────────
//
// One entry per ipcRenderer.invoke channel: the single argument the renderer
// sends and the value the main process resolves with. The preload script only
// forwards channels listed here, and both sides are type-checked against it.

export interface IpcInvokeMap {
  [IPC.NOTEBOOK_LIST]:        { req: void; res: NotebookMeta[] }
  [IPC.NOTEBOOK_CREATE]:      { req: { name: string; subject?: string; color?: string; folderId?: string | null }; res: NotebookMeta }
  [IPC.NOTEBOOK_DELETE]:      { req: { id: string }; res: void }
  [IPC.NOTEBOOK_CATEGORIES]:  { req: void; res: string[] }
  [IPC.NOTEBOOK_MOVE_FOLDER]: { req: { notebookId: string; folderId: string | null }; res: void }

  [IPC.FOLDER_LIST]:   { req: void; res: FolderMeta[] }
  [IPC.FOLDER_CREATE]: { req: { name: string; color?: string }; res: FolderMeta }
  [IPC.FOLDER_UPDATE]: { req: { id: string; name?: string; color?: string }; res: void }
  [IPC.FOLDER_DELETE]: { req: { id: string }; res: void }

  [IPC.PAGE_LIST]:           { req: { notebookId: string }; res: PageMeta[] }
  [IPC.PAGE_CREATE]:         { req: { notebookId: string; template?: PageTemplate }; res: PageMeta }
  [IPC.PAGE_LOAD]:           { req: { notebookId: string; pageId: string }; res: StrokeFile | null }
  [IPC.PAGE_SAVE_STROKES]:   { req: { notebookId: string; pageId: string; strokes: Stroke[]; images?: PageImage[]; metadata: StrokeFile['metadata'] }; res: void }
  [IPC.PAGE_SAVE_THUMBNAIL]: { req: { notebookId: string; pageId: string; base64: string }; res: { thumbnailPath: string; updatedAt: string } | null }
  [IPC.PAGE_DELETE]:         { req: { notebookId: string; pageId: string }; res: void }
  [IPC.PAGE_REORDER]:        { req: { notebookId: string; pageIds: string[] }; res: void }

  [IPC.IMAGE_IMPORT]: { req: { notebookId: string }; res: { filePath: string } | null }
  [IPC.IMAGE_PASTE]:  { req: { notebookId: string; bytes: Uint8Array; ext: string }; res: { filePath: string } }
  [IPC.IMAGE_READ]:   { req: { filePath: string }; res: string | null }

  [IPC.PDF_OPEN_DIALOG]:   { req: void; res: string | null }
  [IPC.PDF_IMPORT_FULL]:   { req: { sourcePath: string; name: string }; res: PDFImportResult }
  [IPC.PDF_READ_BYTES]:    { req: { filePath: string }; res: Uint8Array }
  [IPC.PDF_EXPORT_DIALOG]: { req: { defaultName: string }; res: string | null }
  [IPC.PDF_EXPORT_SAVE]:   { req: { filePath: string; bytes: Uint8Array }; res: void }

  [IPC.OCR_SAVE]:     { req: { pageId: string; text: string }; res: void }
  [IPC.SEARCH_QUERY]: { req: { query: string }; res: SearchResult[] }
}

export type IpcInvokeChannel = keyof IpcInvokeMap
export type IpcRequest<C extends IpcInvokeChannel>  = IpcInvokeMap[C]['req']
export type IpcResponse<C extends IpcInvokeChannel> = IpcInvokeMap[C]['res']
/** Argument list for `invoke(channel, ...)`: empty when the channel takes no payload. */
export type IpcArgs<C extends IpcInvokeChannel> = IpcRequest<C> extends void ? [] : [IpcRequest<C>]

/** Runtime list of the invoke channels, used by the preload allowlist. */
export const IPC_INVOKE_CHANNELS: readonly IpcInvokeChannel[] = (Object.values(IPC) as IpcChannel[]).filter(
  (c): c is IpcInvokeChannel => c !== IPC.APP_BEFORE_CLOSE && c !== IPC.APP_CLOSE_READY
)

/** The API the preload script exposes to the renderer as `window.electronAPI`. */
export interface ElectronAPI {
  platform: string
  invoke<C extends IpcInvokeChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResponse<C>>
  /** Called when the window is about to close; returns an unsubscribe function. */
  onBeforeClose(callback: () => void): () => void
  /** Tell the main process that pending work was flushed and the window may close. */
  confirmClose(): void
}
