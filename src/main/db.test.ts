import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import initSqlJs, { type Database } from 'sql.js'
import * as db from './db'

let dir: string
let dbPath: string

const open = () => db.initDb({ dbPath })
const reopen = async () => { db.closeDb(); await open() }

const nb = (id: string, extra: Partial<{ name: string; subject: string | null; folderId: string | null }> = {}) =>
  db.createNotebook({ id, name: extra.name ?? `Notebook ${id}`, subject: extra.subject ?? null, color: '#123456', folderId: extra.folderId })

const page = (id: string, notebookId: string) =>
  db.createPage({ id, notebookId, template: 'lined', width: 2480, height: 3508 })

/** Read the file on disk with a separate sql.js instance, as a fresh process would. */
async function onDisk<T>(fn: (raw: Database) => T): Promise<T> {
  const SQL = await initSqlJs()
  const raw = new SQL.Database(readFileSync(dbPath))
  try { return fn(raw) } finally { raw.close() }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inknote-db-'))
  dbPath = join(dir, 'nested', 'inknote.db')
  await open()
})

afterEach(() => {
  db.closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe('lifecycle', () => {
  it('creates the file, its directory and a backup copy', () => {
    expect(existsSync(dbPath)).toBe(true)
    expect(existsSync(`${dbPath}.bak`)).toBe(true)
    expect(readFileSync(dbPath).subarray(0, 15).toString()).toBe('SQLite format 3')
  })

  it('persists every mutation to disk immediately', async () => {
    nb('n1')
    expect(await onDisk((raw) => raw.exec('SELECT id FROM notebooks')[0].values)).toEqual([['n1']])
    expect(readdirSync(join(dir, 'nested')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('keeps data across close and reopen', async () => {
    nb('n1', { subject: 'Física' })
    page('p1', 'n1')
    await reopen()
    expect(db.getNotebooks().map((n) => [n.id, n.subject])).toEqual([['n1', 'Física']])
    expect(db.getPages('n1').map((p) => p.id)).toEqual(['p1'])
  })
})

describe('notebooks and pages', () => {
  it('creates, updates and lists notebooks', () => {
    nb('n1', { name: 'Álgebra', subject: 'Mate' })
    nb('n2', { subject: 'Física' })
    nb('n3', { subject: 'Mate' })
    db.updateNotebook('n1', { name: 'Álgebra lineal' })
    const n1 = db.getNotebooks().find((n) => n.id === 'n1')!
    expect(n1).toMatchObject({ name: 'Álgebra lineal', subject: 'Mate', color: '#123456', folderId: null })
    expect(db.getNotebookCategories()).toEqual(['Física', 'Mate'])
    expect(db.notebookExists('n1')).toBe(true)
    expect(db.notebookExists('nope')).toBe(false)
  })

  it('appends pages in order, per notebook', () => {
    nb('n1'); nb('n2')
    expect(page('a', 'n1').pageOrder).toBe(0)
    expect(page('b', 'n1').pageOrder).toBe(1)
    expect(page('x', 'n2').pageOrder).toBe(0)
    expect(page('c', 'n1').pageOrder).toBe(2)
    expect(db.getPages('n1').map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })

  it('stores which PDF page a page shows, independent of its order', () => {
    nb('n1')
    db.createPage({ id: 'p0', notebookId: 'n1', template: 'pdf', width: 612, height: 792, pdfPath: '/x/a.pdf', pdfPageIndex: 0 })
    db.createPage({ id: 'p1', notebookId: 'n1', template: 'pdf', width: 612, height: 792, pdfPath: '/x/a.pdf', pdfPageIndex: 1 })
    db.reorderPages('n1', ['p1', 'p0'])
    expect(db.getPages('n1').map((p) => [p.id, p.pageOrder, p.pdfPageIndex])).toEqual([['p1', 0, 1], ['p0', 1, 0]])
  })

  it('reorder only touches pages of the given notebook', () => {
    nb('n1'); nb('n2')
    page('a', 'n1'); page('b', 'n1'); page('x', 'n2'); page('y', 'n2')
    db.reorderPages('n1', ['b', 'y', 'a'])
    expect(db.getPages('n1').map((p) => p.id)).toEqual(['b', 'a'])
    expect(db.getPages('n2').map((p) => [p.id, p.pageOrder])).toEqual([['x', 0], ['y', 1]])
  })

  it('pageExists checks the owning notebook', () => {
    nb('n1'); nb('n2')
    page('a', 'n1')
    expect(db.pageExists('a', 'n1')).toBe(true)
    expect(db.pageExists('a', 'n2')).toBe(false)
    expect(db.pageExists('zzz', 'n1')).toBe(false)
  })

  it('updates page paths and returns the new timestamp', () => {
    nb('n1'); page('a', 'n1')
    expect(db.updatePagePaths('a', {})).toBeNull()
    const ts = db.updatePagePaths('a', { strokeDataPath: '/d/a.json.gz', thumbnailPath: '/d/a.jpg' })
    const p = db.getPages('n1')[0]
    expect(p).toMatchObject({ strokeDataPath: '/d/a.json.gz', thumbnailPath: '/d/a.jpg', updatedAt: ts })
  })

  it('deletes a single page', () => {
    nb('n1'); page('a', 'n1'); page('b', 'n1')
    db.deletePage('a')
    expect(db.getPages('n1').map((p) => p.id)).toEqual(['b'])
  })

  it('deleting a notebook removes its pages, also on disk', async () => {
    nb('n1'); nb('n2')
    page('a', 'n1'); page('b', 'n1'); page('x', 'n2')
    db.deleteNotebook('n1')
    expect(db.getPages('n1')).toEqual([])
    expect(db.getPages('n2').map((p) => p.id)).toEqual(['x'])
    expect(await onDisk((raw) => raw.exec('SELECT id FROM pages')[0].values)).toEqual([['x']])
  })
})

describe('foreign keys', () => {
  it('are still enforced after the database has been saved', () => {
    // Regression: sql.js reopens the connection inside export(), which turns
    // foreign_keys back off. Every save therefore disabled ON DELETE CASCADE
    // and allowed orphan pages for the rest of the session.
    nb('n1')            // first save happens here
    page('a', 'n1')     // and again
    expect(() => page('orphan', 'no-such-notebook')).toThrow(/FOREIGN KEY/i)
    expect(() => nb('n9', { folderId: 'no-such-folder' })).toThrow(/FOREIGN KEY/i)
  })

  it('a failed statement inside a batch rolls the whole batch back', async () => {
    nb('n1')
    expect(() => db.batch(() => {
      page('a', 'n1')
      page('b', 'missing-notebook')
    })).toThrow()
    expect(db.getPages('n1')).toEqual([])
    expect(await onDisk((raw) => raw.exec('SELECT COUNT(*) FROM pages')[0].values[0][0])).toBe(0)
    // and the database is still usable
    page('c', 'n1')
    expect(db.getPages('n1').map((p) => p.id)).toEqual(['c'])
  })
})

describe('folders', () => {
  it('creates folders in order and moves notebooks between them', () => {
    const f1 = db.createFolder({ id: 'f1', name: 'Semestre 1', color: '#aabbcc' })
    const f2 = db.createFolder({ id: 'f2', name: 'Semestre 2', color: '#aabbcc' })
    expect([f1.sortOrder, f2.sortOrder]).toEqual([0, 1])
    nb('n1', { folderId: 'f1' })
    db.moveNotebookToFolder('n1', 'f2')
    expect(db.getNotebooks()[0].folderId).toBe('f2')
    db.moveNotebookToFolder('n1', null)
    expect(db.getNotebooks()[0].folderId).toBeNull()
    db.updateFolder('f1', { name: 'Primer semestre' })
    expect(db.getFolders().map((f) => f.name)).toEqual(['Primer semestre', 'Semestre 2'])
    expect(db.folderExists('f1')).toBe(true)
    expect(db.folderExists('f9')).toBe(false)
  })

  it('deleting a folder keeps its notebooks and detaches them', () => {
    db.createFolder({ id: 'f1', name: 'F', color: '#aabbcc' })
    nb('n1', { folderId: 'f1' })
    page('a', 'n1')
    db.deleteFolder('f1')
    expect(db.getFolders()).toEqual([])
    expect(db.getNotebooks().map((n) => [n.id, n.folderId])).toEqual([['n1', null]])
    expect(db.getPages('n1')).toHaveLength(1)
  })
})

describe('search', () => {
  beforeEach(() => {
    nb('n1', { name: 'Cálculo' })
    page('a', 'n1'); page('b', 'n1'); page('c', 'n1')
    db.saveOCRText('a', 'La derivada de una función mide su tasa de cambio instantánea en cada punto del dominio.')
    db.saveOCRText('b', 'Descuento del 100% aplicado; ver archivo_final para detalles')
    db.saveOCRText('c', '')
  })

  it('finds text case-insensitively and marks the match in the excerpt', () => {
    const [hit] = db.searchPages('DERIVADA')
    expect(hit).toMatchObject({ pageId: 'a', notebookId: 'n1', notebookName: 'Cálculo', pageOrder: 0 })
    expect(hit.excerpt).toContain('«derivada»')
  })

  it('returns nothing for blank queries or no match', () => {
    expect(db.searchPages('   ')).toEqual([])
    expect(db.searchPages('integral')).toEqual([])
  })

  it('treats % and _ literally instead of as wildcards', () => {
    expect(db.searchPages('%').map((r) => r.pageId)).toEqual(['b'])
    expect(db.searchPages('archivo_final').map((r) => r.pageId)).toEqual(['b'])
    expect(db.searchPages('archivoXfinal')).toEqual([])
    expect(db.searchPages('_')).toHaveLength(1)
  })

  it('is not injectable through the query', () => {
    expect(db.searchPages(`' OR 1=1 --`)).toEqual([])
    expect(db.searchPages(`"; DROP TABLE pages; --`)).toEqual([])
    expect(db.getPages('n1')).toHaveLength(3)
  })

  it('shortens long text around the match', () => {
    db.saveOCRText('c', `${'x'.repeat(300)} aguja ${'y'.repeat(300)}`)
    const [hit] = db.searchPages('aguja')
    expect(hit.excerpt.startsWith('…')).toBe(true)
    expect(hit.excerpt.endsWith('…')).toBe(true)
    expect(hit.excerpt).toContain('«aguja»')
    expect(hit.excerpt.length).toBeLessThan(130)
  })
})

describe('recovery', () => {
  it('restores the backup when the database file is damaged', async () => {
    nb('n1'); page('a', 'n1')
    await reopen()                       // the backup now contains n1
    db.closeDb()
    writeFileSync(dbPath, Buffer.from('this is not a sqlite file at all, sorry'))
    await open()
    expect(db.getNotebooks().map((n) => n.id)).toEqual(['n1'])
    expect(db.getPages('n1').map((p) => p.id)).toEqual(['a'])
    // the damaged file is kept for inspection
    expect(readdirSync(join(dir, 'nested')).some((f) => f.startsWith('inknote.db.corrupt-'))).toBe(true)
  })

  it('restores the backup when the database file is truncated', async () => {
    nb('n1')
    for (let i = 0; i < 40; i++) page(`p${i}`, 'n1')
    await reopen()
    db.closeDb()
    const bytes = readFileSync(dbPath)
    writeFileSync(dbPath, bytes.subarray(0, Math.floor(bytes.length / 2)))
    await open()
    expect(db.getPages('n1')).toHaveLength(40)
  })

  it('uses the backup when the main file is missing', async () => {
    nb('n1')
    await reopen()
    db.closeDb()
    rmSync(dbPath)
    await open()
    expect(db.getNotebooks().map((n) => n.id)).toEqual(['n1'])
  })

  it('refuses to start from an empty database when file and backup are both unreadable', async () => {
    nb('n1')
    db.closeDb()
    writeFileSync(dbPath, 'garbage')
    writeFileSync(`${dbPath}.bak`, 'more garbage')
    await expect(open()).rejects.toThrow(/copia de respaldo/)
    // nothing was overwritten with an empty database
    expect(existsSync(dbPath)).toBe(false)
    expect(readFileSync(`${dbPath}.bak`, 'utf8')).toBe('more garbage')
  })

  it('does not replace a good backup with a newer damaged file', async () => {
    nb('n1')
    await reopen()
    db.closeDb()
    const good = readFileSync(`${dbPath}.bak`)
    writeFileSync(dbPath, 'garbage')
    await open()
    db.closeDb()
    // after recovery both files are valid again
    const SQL = await initSqlJs()
    for (const f of [dbPath, `${dbPath}.bak`]) {
      const raw = new SQL.Database(readFileSync(f))
      expect(raw.exec('SELECT id FROM notebooks')[0].values).toEqual([['n1']])
      raw.close()
    }
    expect(good.length).toBeGreaterThan(0)
  })
})

describe('migrations', () => {
  it('upgrades a database created before OCR, folders and PDF page indexes', async () => {
    db.closeDb()
    const SQL = await initSqlJs()
    const old = new SQL.Database()
    old.exec(`
      CREATE TABLE notebooks (id TEXT PRIMARY KEY, name TEXT NOT NULL, subject TEXT,
        color TEXT NOT NULL DEFAULT '#1a1a2e', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE pages (id TEXT PRIMARY KEY,
        notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
        page_order INTEGER NOT NULL DEFAULT 0, width INTEGER NOT NULL DEFAULT 2480, height INTEGER NOT NULL DEFAULT 3508,
        template TEXT NOT NULL DEFAULT 'blank', pdf_path TEXT, stroke_data_path TEXT, thumbnail_path TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO notebooks VALUES ('n1', 'Viejo', NULL, '#000000', '2024-01-01', '2024-01-01');
      INSERT INTO pages VALUES ('p0', 'n1', 0, 612, 792, 'pdf', '/x/a.pdf', NULL, NULL, '2024-01-01', '2024-01-01');
      INSERT INTO pages VALUES ('p1', 'n1', 1, 612, 792, 'pdf', '/x/a.pdf', NULL, NULL, '2024-01-01', '2024-01-01');
      INSERT INTO pages VALUES ('p2', 'n1', 2, 2480, 3508, 'lined', NULL, NULL, NULL, '2024-01-01', '2024-01-01');
    `)
    writeFileSync(dbPath, old.export())
    old.close()
    rmSync(`${dbPath}.bak`, { force: true })

    await open()
    expect(db.getNotebooks()[0]).toMatchObject({ id: 'n1', folderId: null })
    expect(db.getPages('n1').map((p) => p.pdfPageIndex)).toEqual([0, 1, null])
    db.saveOCRText('p2', 'hola')
    expect(db.searchPages('hola').map((r) => r.pageId)).toEqual(['p2'])

    // Running the migrations again on the upgraded file changes nothing
    copyFileSync(dbPath, `${dbPath}.copy`)
    await reopen()
    expect(db.getPages('n1').map((p) => p.pdfPageIndex)).toEqual([0, 1, null])
  })
})
