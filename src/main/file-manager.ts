/**
 * file-manager.ts — Filesystem operations for InkNote.
 *
 * Directory layout (under the data root, `<userData>/data/notebooks`):
 *
 *   {notebook-id}/
 *     pages/
 *       page-{page-id}.json.gz   ← stroke data (gzip JSON, atomic write)
 *     thumbnails/
 *       thumb-{page-id}.jpg
 *     assets/
 *       {uuid}.pdf               ← imported PDFs
 *       img-{uuid}.{ext}         ← inserted images
 *
 * This module does not import Electron: the data root is injected with
 * initFileManager(), which keeps it testable under plain Node.
 */

import { join, extname, resolve, relative, isAbsolute, sep } from 'path'
import { mkdirSync, existsSync, readFileSync, copyFileSync, rmSync, renameSync, realpathSync } from 'fs'
import { randomUUID } from 'crypto'
import { gzipSync, gunzipSync } from 'zlib'
import type { StrokeFile } from '../shared/types.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { isId, parseStrokeFile } from './validate.js'

// ── Data root ──────────────────────────────────────────────────────────────────

let _baseDir: string | null = null
/** `_baseDir` with symlinks resolved (they differ when userData sits behind a link or junction). */
let _realBaseDir: string | null = null

/** Set the directory that holds every notebook. Must be called before any other function. */
export function initFileManager(dataRoot: string): void {
  mkdirSync(dataRoot, { recursive: true })
  _baseDir = resolve(dataRoot)
  _realBaseDir = realpathSync(_baseDir)
}

function baseDir(): string {
  if (!_baseDir) throw new Error('File manager not initialised — call initFileManager() first')
  return _baseDir
}

// ── Path safety ────────────────────────────────────────────────────────────────
//
// Notebook/page ids come from the renderer and are interpolated into paths, so
// reject anything that isn't a plain id (no separators, no "..").

function safeId(id: string): string {
  if (!isId(id)) throw new Error(`Invalid id: ${String(id)}`)
  return id
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * True if `filePath` points inside the notebook data directory.
 *
 * The check is done on the normalised path and, when the file exists, again
 * on its real path, so neither `..` segments nor a symlink planted inside the
 * data directory can lead outside of it.
 */
export function isInsideDataDir(filePath: unknown): filePath is string {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) return false
  if (!isAbsolute(filePath)) return false
  const root = baseDir()
  const realRoot = _realBaseDir ?? root
  const normalised = resolve(filePath)
  if (!isInside(root, normalised) && !isInside(realRoot, normalised)) return false
  if (!existsSync(normalised)) return true
  try {
    return isInside(realRoot, realpathSync(normalised))
  } catch {
    return false
  }
}

export const IMAGE_EXTS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])

/** Lower-case extension without the dot ('' when there is none). */
export function fileExt(filePath: string): string {
  return extname(filePath).slice(1).toLowerCase()
}

// ── Directory helpers ──────────────────────────────────────────────────────────

const nbDir         = (nbId: string) => join(baseDir(), safeId(nbId))
const pagesDir      = (nbId: string) => join(nbDir(nbId), 'pages')
const thumbnailsDir = (nbId: string) => join(nbDir(nbId), 'thumbnails')
const assetsDir     = (nbId: string) => join(nbDir(nbId), 'assets')

export function ensureNotebookDirs(notebookId: string): void {
  mkdirSync(pagesDir(notebookId),      { recursive: true })
  mkdirSync(thumbnailsDir(notebookId), { recursive: true })
  mkdirSync(assetsDir(notebookId),     { recursive: true })
}

// ── Stroke data ────────────────────────────────────────────────────────────────

export class CorruptStrokeFileError extends Error {
  constructor(public readonly backupPath: string) {
    super(`El archivo de la página está dañado y no se pudo leer. Se conservó una copia en ${backupPath}`)
    this.name = 'CorruptStrokeFileError'
  }
}

export function saveStrokeData(notebookId: string, pageId: string, file: StrokeFile): string {
  ensureNotebookDirs(notebookId)
  const filePath = join(pagesDir(notebookId), `page-${safeId(pageId)}.json.gz`)
  atomicWriteFileSync(filePath, gzipSync(Buffer.from(JSON.stringify(file), 'utf8')))
  return filePath
}

/**
 * Load a page's strokes. Returns null for a page that was never saved.
 *
 * A file that exists but cannot be decoded is moved aside (so the next save
 * does not destroy whatever is recoverable) and reported with
 * CorruptStrokeFileError instead of being shown as an empty page.
 */
export function loadStrokeData(notebookId: string, pageId: string): StrokeFile | null {
  safeId(pageId)
  const gzPath   = join(pagesDir(notebookId), `page-${pageId}.json.gz`)
  const jsonPath = join(pagesDir(notebookId), `page-${pageId}.json`)   // pre-gzip format

  let corrupt: string | null = null

  if (existsSync(gzPath)) {
    try {
      const file = parseStrokeFile(gunzipSync(readFileSync(gzPath)).toString('utf8'))
      if (file) return file
    } catch {
      // fall through: treated as corrupt below
    }
    corrupt = gzPath
  }

  if (existsSync(jsonPath)) {
    const file = parseStrokeFile(readFileSync(jsonPath, 'utf8'))
    if (file) return file
    corrupt ??= jsonPath
  }

  if (!corrupt) return null
  const backupPath = `${corrupt}.corrupt-${Date.now()}`
  renameSync(corrupt, backupPath)
  throw new CorruptStrokeFileError(backupPath)
}

// ── Thumbnails ─────────────────────────────────────────────────────────────────

/** Save a JPEG thumbnail given as a data URL or bare base64. */
export function saveThumbnail(notebookId: string, pageId: string, base64: string): string {
  ensureNotebookDirs(notebookId)
  const filePath = join(thumbnailsDir(notebookId), `thumb-${safeId(pageId)}.jpg`)
  const raw = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64
  const buffer = Buffer.from(raw, 'base64')
  // JPEG files start with FF D8 FF
  if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    throw new Error('Thumbnail is not a JPEG image')
  }
  atomicWriteFileSync(filePath, buffer)
  return filePath
}

// ── PDF import ─────────────────────────────────────────────────────────────────

/** Copy a PDF into a notebook's assets folder. Returns the absolute dest path. */
export function importPDF(notebookId: string, sourcePath: string): string {
  ensureNotebookDirs(notebookId)
  const destPath = join(assetsDir(notebookId), `${randomUUID()}.pdf`)
  copyFileSync(sourcePath, destPath)
  return destPath
}

// ── Image import ───────────────────────────────────────────────────────────────

/** Copy an image file into a notebook's assets folder. Returns the absolute dest path. */
export function importImage(notebookId: string, sourcePath: string): string {
  const ext = fileExt(sourcePath)
  if (!IMAGE_EXTS.has(ext)) throw new Error(`Unsupported image type: .${ext}`)
  ensureNotebookDirs(notebookId)
  const destPath = join(assetsDir(notebookId), `img-${randomUUID()}.${ext}`)
  copyFileSync(sourcePath, destPath)
  return destPath
}

/** Save a raw image buffer (from the clipboard) into a notebook's assets folder. */
export function saveImageFromBuffer(notebookId: string, bytes: Uint8Array, ext: string): string {
  const safeExt = String(ext).toLowerCase()
  if (!IMAGE_EXTS.has(safeExt)) throw new Error(`Unsupported image type: .${safeExt}`)
  ensureNotebookDirs(notebookId)
  const destPath = join(assetsDir(notebookId), `img-${randomUUID()}.${safeExt}`)
  atomicWriteFileSync(destPath, bytes)
  return destPath
}

// ── Deletion ───────────────────────────────────────────────────────────────────

/** Remove a page's stroke data and thumbnail from disk (assets are shared, kept). */
export function deletePageFiles(notebookId: string, pageId: string): void {
  safeId(pageId)
  const candidates = [
    join(pagesDir(notebookId), `page-${pageId}.json.gz`),
    join(pagesDir(notebookId), `page-${pageId}.json`),
    join(thumbnailsDir(notebookId), `thumb-${pageId}.jpg`),
  ]
  for (const path of candidates) rmSync(path, { force: true })
}

export function deleteNotebookFiles(notebookId: string): void {
  rmSync(nbDir(notebookId), { recursive: true, force: true })
}
