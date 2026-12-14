/**
 * db.ts — SQLite via sql.js (WebAssembly, no native compilation required).
 *
 * sql.js keeps the whole database in memory; nothing reaches the disk until
 * the file is exported. Every mutation (or batch of mutations) is therefore
 * followed by persist(), which writes the export to a temp file, fsyncs it
 * and renames it over the database file, so a crash never leaves a truncated
 * database behind.
 *
 * The module has no Electron imports: the database path and the location of
 * the sql.js WASM binary are passed to initDb(), so it runs under plain Node
 * in the tests.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'fs'
import { dirname } from 'path'
import type { Database, SqlJsStatic, SqlValue } from 'sql.js'
import type { FolderMeta, NotebookMeta, PageMeta, PageTemplate, SearchResult } from '../shared/types.js'
import { atomicWriteFileSync } from './atomic-write.js'

// ── Internal state ─────────────────────────────────────────────────────────────

let db: Database | null = null
let dbPath = ''

// ── Query helpers ──────────────────────────────────────────────────────────────

type Row = Record<string, SqlValue>

function assertDb(): Database {
  if (!db) throw new Error('Database not initialised — call initDb() first')
  return db
}

/** SELECT → array of row objects */
function all(sql: string, params: SqlValue[] = []): Row[] {
  const stmt = assertDb().prepare(sql)
  try {
    stmt.bind(params)
    const rows: Row[] = []
    while (stmt.step()) rows.push(stmt.getAsObject() as Row)
    return rows
  } finally {
    stmt.free()
  }
}

/** SELECT → first row or null */
function one(sql: string, params: SqlValue[] = []): Row | null {
  const stmt = assertDb().prepare(sql)
  try {
    stmt.bind(params)
    return stmt.step() ? (stmt.getAsObject() as Row) : null
  } finally {
    stmt.free()
  }
}

/** INSERT / UPDATE / DELETE (persisted immediately unless inside batch()) */
function run(sql: string, params: SqlValue[] = []): void {
  assertDb().run(sql, params)
  if (batchDepth === 0) persist()
}

/** Run multiple statements (DDL) without persisting on each */
function exec(sql: string): void {
  assertDb().exec(sql)
}

let batchDepth = 0

/**
 * Run several mutations in one transaction and persist once at the end.
 * Not re-entrant: nested calls simply join the outer transaction.
 */
export function batch<T>(fn: () => T): T {
  const d = assertDb()
  if (batchDepth > 0) return fn()
  d.run('BEGIN')
  batchDepth++
  try {
    const result = fn()
    d.run('COMMIT')
    return result
  } catch (e) {
    d.run('ROLLBACK')
    throw e
  } finally {
    batchDepth--
    persist()
  }
}

// ── Atomic persistence ─────────────────────────────────────────────────────────

function persist(): void {
  if (!db || !dbPath) return
  const bytes = db.export()
  // sql.js closes and reopens the connection inside export(), which resets
  // per-connection pragmas. Without this, foreign keys (and ON DELETE CASCADE)
  // silently stop being enforced after the first save.
  db.run('PRAGMA foreign_keys = ON')
  atomicWriteFileSync(dbPath, bytes)
}

// ── Schema ─────────────────────────────────────────────────────────────────────

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS folders (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT '#6B7280',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notebooks (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    subject     TEXT,
    color       TEXT NOT NULL DEFAULT '#1a1a2e',
    folder_id   TEXT REFERENCES folders(id),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pages (
    id                TEXT PRIMARY KEY,
    notebook_id       TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    page_order        INTEGER NOT NULL DEFAULT 0,
    width             INTEGER NOT NULL DEFAULT 2480,
    height            INTEGER NOT NULL DEFAULT 3508,
    template          TEXT NOT NULL DEFAULT 'blank',
    pdf_path          TEXT,
    stroke_data_path  TEXT,
    thumbnail_path    TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_pages_notebook
    ON pages (notebook_id, page_order);
`

// ── Migrations ─────────────────────────────────────────────────────────────────

function runMigrations(): void {
  // Add ocr_text column if missing
  const pageCols = all('PRAGMA table_info(pages)')
  if (!pageCols.some((c) => c['name'] === 'ocr_text')) {
    exec('ALTER TABLE pages ADD COLUMN ocr_text TEXT')
  }

  // Add folder_id to notebooks if missing (for DBs created before folders feature)
  const nbCols = all('PRAGMA table_info(notebooks)')
  if (!nbCols.some((c) => c['name'] === 'folder_id')) {
    exec('ALTER TABLE notebooks ADD COLUMN folder_id TEXT REFERENCES folders(id)')
  }

  // Add pdf_page_index: which page of the source PDF a page shows. Older DBs
  // derived it from page_order, so backfill from there (keeps what users saw).
  if (!pageCols.some((c) => c['name'] === 'pdf_page_index')) {
    exec('ALTER TABLE pages ADD COLUMN pdf_page_index INTEGER')
    exec('UPDATE pages SET pdf_page_index = page_order WHERE pdf_path IS NOT NULL')
  }
}

// ── Lifecycle ──────────────────────────────────────────────────────────────────

export interface InitDbOptions {
  /** Absolute path of the database file. */
  dbPath: string
  /** Resolves the path of a sql.js asset (`sql-wasm.wasm`). Omit to use sql.js' default lookup. */
  locateFile?: (file: string) => string
}

/** Open a database image and make sure it is a readable SQLite file. */
function openDatabase(SQL: SqlJsStatic, bytes: Uint8Array): Database {
  const candidate = new SQL.Database(bytes)
  try {
    // Throws "file is not a database" / "malformed" on a damaged image
    const res = candidate.exec('PRAGMA quick_check')
    const verdict = res[0]?.values[0]?.[0]
    if (verdict !== 'ok') throw new Error(`integrity check failed: ${String(verdict)}`)
    return candidate
  } catch (e) {
    candidate.close()
    throw e
  }
}

/**
 * Load (or create) the database.
 *
 * Recovery: after every successful load the file is copied to `<db>.bak`. If
 * the main file is unreadable on a later start, it is moved aside as
 * `<db>.corrupt-<timestamp>` and the backup is used instead. If neither can
 * be read, initDb throws rather than silently starting from an empty database
 * (the notebook files are still on disk and would look orphaned).
 */
export async function initDb(options: InitDbOptions): Promise<void> {
  const { default: initSqlJs } = await import('sql.js')
  const SQL = await initSqlJs(options.locateFile ? { locateFile: options.locateFile } : undefined)

  dbPath = options.dbPath
  mkdirSync(dirname(dbPath), { recursive: true })
  const backupPath = `${dbPath}.bak`

  if (existsSync(dbPath)) {
    try {
      db = openDatabase(SQL, readFileSync(dbPath))
    } catch (mainError) {
      console.error('[InkNote] Database file is unreadable:', mainError)
      const corruptPath = `${dbPath}.corrupt-${Date.now()}`
      renameSync(dbPath, corruptPath)
      if (!existsSync(backupPath)) {
        throw new Error(`La base de datos está dañada y no hay copia de respaldo. El archivo dañado se conservó en ${corruptPath}`, { cause: mainError })
      }
      try {
        db = openDatabase(SQL, readFileSync(backupPath))
      } catch (backupError) {
        throw new Error(`La base de datos y su copia de respaldo están dañadas. El archivo dañado se conservó en ${corruptPath}`, { cause: backupError })
      }
      console.warn('[InkNote] Restored the database from', backupPath)
    }
  } else if (existsSync(backupPath)) {
    // The main file vanished (interrupted rename, manual deletion): use the backup
    db = openDatabase(SQL, readFileSync(backupPath))
  } else {
    db = new SQL.Database()
  }

  db.run('PRAGMA foreign_keys = ON')
  batchDepth = 0
  exec(SCHEMA)
  runMigrations()
  persist()
  // The file on disk is now known to be good: keep it as the recovery copy
  copyFileSync(dbPath, backupPath)
}

export function closeDb(): void {
  if (!db) return
  try {
    persist()
  } finally {
    db.close()
    db = null
  }
}

// ── Row ↔ Meta helpers ─────────────────────────────────────────────────────────

function toFolder(r: Row): FolderMeta {
  return {
    id:        r['id'] as string,
    name:      r['name'] as string,
    color:     r['color'] as string,
    sortOrder: r['sort_order'] as number,
    createdAt: r['created_at'] as string,
  }
}

function toNb(r: Row): NotebookMeta {
  return {
    id:        r['id'] as string,
    name:      r['name'] as string,
    subject:   r['subject'] as string | null,
    color:     r['color'] as string,
    folderId:  (r['folder_id'] as string | null) ?? null,
    createdAt: r['created_at'] as string,
    updatedAt: r['updated_at'] as string,
  }
}

function toPage(r: Row): PageMeta {
  return {
    id:              r['id'] as string,
    notebookId:      r['notebook_id'] as string,
    pageOrder:       r['page_order'] as number,
    width:           r['width'] as number,
    height:          r['height'] as number,
    template:        r['template'] as PageTemplate,
    pdfPath:         r['pdf_path'] as string | null,
    pdfPageIndex:    (r['pdf_page_index'] as number | null) ?? null,
    strokeDataPath:  r['stroke_data_path'] as string | null,
    thumbnailPath:   r['thumbnail_path'] as string | null,
    createdAt:       r['created_at'] as string,
    updatedAt:       r['updated_at'] as string,
  }
}

// ── Folders ────────────────────────────────────────────────────────────────────

export function createFolder(
  data: Pick<FolderMeta, 'id' | 'name' | 'color'>
): FolderMeta {
  const now = new Date().toISOString()
  const maxRow = one('SELECT MAX(sort_order) AS m FROM folders')
  const sortOrder = ((maxRow?.['m'] as number | null) ?? -1) + 1
  run(
    'INSERT INTO folders (id, name, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?)',
    [data.id, data.name, data.color, sortOrder, now]
  )
  return { id: data.id, name: data.name, color: data.color, sortOrder, createdAt: now }
}

export function getFolders(): FolderMeta[] {
  return all('SELECT * FROM folders ORDER BY sort_order, created_at').map(toFolder)
}

export function updateFolder(
  id: string,
  data: Partial<Pick<FolderMeta, 'name' | 'color'>>
): void {
  const sets: string[] = []
  const vals: SqlValue[] = []
  if (data.name  !== undefined) { sets.push('name = ?');  vals.push(data.name) }
  if (data.color !== undefined) { sets.push('color = ?'); vals.push(data.color) }
  if (sets.length === 0) return
  vals.push(id)
  run(`UPDATE folders SET ${sets.join(', ')} WHERE id = ?`, vals)
}

export function deleteFolder(id: string): void {
  // Detach notebooks first (SQLite doesn't support ON DELETE SET NULL easily)
  batch(() => {
    run('UPDATE notebooks SET folder_id = NULL WHERE folder_id = ?', [id])
    run('DELETE FROM folders WHERE id = ?', [id])
  })
}

// ── Notebooks ──────────────────────────────────────────────────────────────────

export function createNotebook(
  data: Pick<NotebookMeta, 'id' | 'name' | 'subject' | 'color'> & { folderId?: string | null }
): NotebookMeta {
  const now = new Date().toISOString()
  run(
    'INSERT INTO notebooks (id, name, subject, color, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [data.id, data.name, data.subject ?? null, data.color, data.folderId ?? null, now, now]
  )
  return { ...data, subject: data.subject ?? null, folderId: data.folderId ?? null, createdAt: now, updatedAt: now }
}

export function getNotebooks(): NotebookMeta[] {
  return all('SELECT * FROM notebooks ORDER BY created_at DESC').map(toNb)
}

export function updateNotebook(
  id: string,
  data: Partial<Pick<NotebookMeta, 'name' | 'subject' | 'color' | 'folderId'>>
): void {
  const now = new Date().toISOString()
  const sets: string[] = []
  const vals: SqlValue[] = []
  if (data.name     !== undefined) { sets.push('name = ?');      vals.push(data.name) }
  if (data.subject  !== undefined) { sets.push('subject = ?');   vals.push(data.subject) }
  if (data.color    !== undefined) { sets.push('color = ?');     vals.push(data.color) }
  if (data.folderId !== undefined) { sets.push('folder_id = ?'); vals.push(data.folderId) }
  if (sets.length === 0) return
  sets.push('updated_at = ?')
  vals.push(now, id)
  run(`UPDATE notebooks SET ${sets.join(', ')} WHERE id = ?`, vals)
}

export function deleteNotebook(id: string): void {
  // Pages are also removed by ON DELETE CASCADE; the explicit delete keeps
  // this correct even on a connection where foreign keys are off.
  batch(() => {
    run('DELETE FROM pages WHERE notebook_id = ?', [id])
    run('DELETE FROM notebooks WHERE id = ?', [id])
  })
}

export function notebookExists(id: string): boolean {
  return one('SELECT 1 AS x FROM notebooks WHERE id = ?', [id]) !== null
}

export function folderExists(id: string): boolean {
  return one('SELECT 1 AS x FROM folders WHERE id = ?', [id]) !== null
}

export function moveNotebookToFolder(notebookId: string, folderId: string | null): void {
  updateNotebook(notebookId, { folderId })
}

export function getNotebookCategories(): string[] {
  return all(
    'SELECT DISTINCT subject FROM notebooks WHERE subject IS NOT NULL ORDER BY subject'
  ).map((r) => r['subject'] as string)
}

// ── Pages ──────────────────────────────────────────────────────────────────────

export function createPage(data: {
  id: string; notebookId: string; template: PageTemplate; width: number; height: number
  pdfPath?: string | null; pdfPageIndex?: number | null
}): PageMeta {
  const now = new Date().toISOString()
  const r = one('SELECT MAX(page_order) AS m FROM pages WHERE notebook_id = ?', [data.notebookId])
  const order = ((r?.['m'] as number | null) ?? -1) + 1
  const pdfPath      = data.pdfPath ?? null
  const pdfPageIndex = data.pdfPageIndex ?? null

  run(
    `INSERT INTO pages
       (id, notebook_id, page_order, width, height, template,
        pdf_path, pdf_page_index, stroke_data_path, thumbnail_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    [data.id, data.notebookId, order, data.width, data.height, data.template,
     pdfPath, pdfPageIndex, now, now]
  )

  return {
    id: data.id, notebookId: data.notebookId, pageOrder: order,
    width: data.width, height: data.height, template: data.template,
    pdfPath, pdfPageIndex, strokeDataPath: null, thumbnailPath: null,
    createdAt: now, updatedAt: now,
  }
}

/** True if the page exists and belongs to the given notebook. */
export function pageExists(id: string, notebookId: string): boolean {
  return one('SELECT 1 AS x FROM pages WHERE id = ? AND notebook_id = ?', [id, notebookId]) !== null
}


export function getPages(notebookId: string): PageMeta[] {
  return all(
    'SELECT * FROM pages WHERE notebook_id = ? ORDER BY page_order',
    [notebookId]
  ).map(toPage)
}

export function deletePage(id: string): void {
  run('DELETE FROM pages WHERE id = ?', [id])
}

export function reorderPages(notebookId: string, pageIds: string[]): void {
  const now = new Date().toISOString()
  batch(() => {
    pageIds.forEach((id, i) =>
      run('UPDATE pages SET page_order = ?, updated_at = ? WHERE id = ? AND notebook_id = ?',
        [i, now, id, notebookId])
    )
  })
}

export function updatePagePaths(
  id: string,
  paths: Partial<{ strokeDataPath: string; thumbnailPath: string; pdfPath: string }>
): string | null {
  const now = new Date().toISOString()
  const sets: string[] = []
  const vals: SqlValue[] = []
  if (paths.strokeDataPath !== undefined) { sets.push('stroke_data_path = ?'); vals.push(paths.strokeDataPath) }
  if (paths.thumbnailPath  !== undefined) { sets.push('thumbnail_path = ?');   vals.push(paths.thumbnailPath) }
  if (paths.pdfPath        !== undefined) { sets.push('pdf_path = ?');         vals.push(paths.pdfPath) }
  if (sets.length === 0) return null
  sets.push('updated_at = ?')
  vals.push(now, id)
  run(`UPDATE pages SET ${sets.join(', ')} WHERE id = ?`, vals)
  return now
}

// ── OCR + Search ────────────────────────────────────────────────────────────────

export function saveOCRText(pageId: string, text: string): void {
  const now = new Date().toISOString()
  run('UPDATE pages SET ocr_text = ?, updated_at = ? WHERE id = ?', [text, now, pageId])
}

/** Extract a short excerpt showing the match with surrounding context. */
function buildExcerpt(text: string, query: string, maxLen = 120): string {
  const lower = text.toLowerCase()
  const idx   = lower.indexOf(query.toLowerCase())
  if (idx === -1) return text.slice(0, maxLen) + (text.length > maxLen ? '…' : '')
  const start  = Math.max(0, idx - 30)
  const end    = Math.min(text.length, idx + query.length + 60)
  const before = start > 0 ? '…' : ''
  const after  = end < text.length ? '…' : ''
  const raw    = text.slice(start, end)
  // Mark the match with guillemets for the renderer to highlight
  const marked = raw.replace(
    new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
    (m) => `«${m}»`
  )
  return before + marked + after
}

export function searchPages(query: string): SearchResult[] {
  const q = query.trim()
  if (!q) return []

  try {
    const rows = all(
      `SELECT
         p.id          AS page_id,
         p.notebook_id,
         n.name        AS notebook_name,
         p.page_order,
         p.ocr_text
       FROM pages     p
       JOIN notebooks n ON n.id = p.notebook_id
       WHERE p.ocr_text LIKE ? ESCAPE '\\'
       LIMIT 30`,
      [`%${q.replace(/[%_\\]/g, '\\$&')}%`]
    )
    return rows.map((r) => ({
      pageId:       r['page_id']       as string,
      notebookId:   r['notebook_id']   as string,
      notebookName: r['notebook_name'] as string,
      pageOrder:    r['page_order']    as number,
      excerpt:      buildExcerpt(r['ocr_text'] as string ?? '', q),
    }))
  } catch (e) {
    console.error('[InkNote] searchPages failed:', e)
    return []
  }
}
