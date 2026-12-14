import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, sep } from 'path'
import { gunzipSync, gzipSync } from 'zlib'
import type { StrokeFile } from '../shared/types'
import {
  CorruptStrokeFileError, deleteNotebookFiles, deletePageFiles, fileExt, importImage, importPDF,
  initFileManager, isInsideDataDir, loadStrokeData, saveImageFromBuffer, saveStrokeData, saveThumbnail,
} from './file-manager'

let sandbox: string
let root: string
let outside: string

const NB = 'nb-0001'
const PAGE = 'page-0001'

const strokeFile = (): StrokeFile => ({
  version: 1,
  pageId: PAGE,
  strokes: [{
    id: 's1', points: [{ x: 1, y: 2, pressure: 0.5, timestamp: 3 }], tool: 'pen', color: '#000000',
    baseWidth: 4, opacity: 1, pressureCurve: 'smooth', timestamp: 0,
  }],
  images: [],
  metadata: { template: 'lined', width: 2480, height: 3508 },
})

beforeAll(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'inknote-fm-')))
  root = join(sandbox, 'data', 'notebooks')
  outside = join(sandbox, 'outside')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.txt'), 'secret')
  writeFileSync(join(outside, 'photo.png'), 'not really a png')
  writeFileSync(join(outside, 'doc.pdf'), '%PDF-1.4')
  initFileManager(root)
})

afterAll(() => { rmSync(sandbox, { recursive: true, force: true }) })

/** Creating symlinks needs a privilege on Windows; tests that rely on them are skipped without it. */
function trySymlink(target: string, path: string): boolean {
  try {
    symlinkSync(target, path)
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EPERM') return false
    throw e
  }
}

describe('isInsideDataDir', () => {
  it('accepts paths inside the data directory, existing or not', () => {
    saveStrokeData(NB, PAGE, strokeFile())
    expect(isInsideDataDir(join(root, NB, 'pages', `page-${PAGE}.json.gz`))).toBe(true)
    expect(isInsideDataDir(join(root, NB, 'assets', 'not-yet.png'))).toBe(true)
  })

  it('rejects the root itself, siblings and anything outside', () => {
    expect(isInsideDataDir(root)).toBe(false)
    expect(isInsideDataDir(dirname(root))).toBe(false)
    expect(isInsideDataDir(`${root}-evil${sep}x.png`)).toBe(false)
    expect(isInsideDataDir(join(outside, 'secret.txt'))).toBe(false)
    expect(isInsideDataDir('/etc/passwd')).toBe(false)
  })

  it('rejects traversal with ".." segments', () => {
    expect(isInsideDataDir(`${root}${sep}${NB}${sep}..${sep}..${sep}..${sep}outside${sep}secret.txt`)).toBe(false)
    expect(isInsideDataDir(`${root}${sep}..${sep}..${sep}outside${sep}secret.txt`)).toBe(false)
    // ".." that stays inside is fine
    expect(isInsideDataDir(`${root}${sep}${NB}${sep}pages${sep}..${sep}assets${sep}a.png`)).toBe(true)
  })

  it('rejects relative paths, NUL bytes and non-strings', () => {
    expect(isInsideDataDir('notebooks/x.png')).toBe(false)
    expect(isInsideDataDir(`${root}${sep}a\0.png`)).toBe(false)
    for (const bad of ['', null, undefined, 42, {}, [root]]) expect(isInsideDataDir(bad)).toBe(false)
  })

  it('rejects a symlink inside the data directory that points outside', (ctx) => {
    const link = join(root, NB, 'assets', 'link.png')
    mkdirSync(dirname(link), { recursive: true })
    if (!trySymlink(join(outside, 'secret.txt'), link)) return ctx.skip()
    expect(isInsideDataDir(link)).toBe(false)

    const dirLink = join(root, NB, 'assets', 'dir')
    if (!trySymlink(outside, dirLink)) return ctx.skip()
    expect(isInsideDataDir(join(dirLink, 'secret.txt'))).toBe(false)
  })

  it('accepts files reached through a symlinked data root', (ctx) => {
    // e.g. a userData directory that sits behind a link or junction
    const linkedRoot = join(sandbox, 'linked-root')
    if (!trySymlink(root, linkedRoot)) return ctx.skip()
    initFileManager(linkedRoot)
    try {
      expect(isInsideDataDir(join(linkedRoot, NB, 'pages', `page-${PAGE}.json.gz`))).toBe(true)
      expect(isInsideDataDir(join(root, NB, 'pages', `page-${PAGE}.json.gz`))).toBe(true)
      expect(isInsideDataDir(join(outside, 'secret.txt'))).toBe(false)
    } finally {
      initFileManager(root)
    }
  })
})

describe('ids in paths', () => {
  it('refuses notebook and page ids that are not plain ids', () => {
    for (const bad of ['..', '../x', 'a/b', 'a\\b', '', 'a.b']) {
      expect(() => saveStrokeData(bad, PAGE, strokeFile())).toThrow(/Invalid id/)
      expect(() => saveStrokeData(NB, bad, strokeFile())).toThrow(/Invalid id/)
      expect(() => loadStrokeData(NB, bad)).toThrow(/Invalid id/)
      expect(() => loadStrokeData(bad, PAGE)).toThrow(/Invalid id/)
      expect(() => deletePageFiles(NB, bad)).toThrow(/Invalid id/)
      expect(() => deleteNotebookFiles(bad)).toThrow(/Invalid id/)
      expect(() => saveThumbnail(NB, bad, '/9j/')).toThrow(/Invalid id/)
    }
    // nothing was created outside the root
    expect(readdirSync(sandbox).filter((f) => f !== 'linked-root').sort()).toEqual(['data', 'outside'])
  })
})

describe('stroke data', () => {
  it('round-trips a page through gzip', () => {
    const path = saveStrokeData(NB, 'p-rt', strokeFile())
    expect(path).toBe(join(root, NB, 'pages', 'page-p-rt.json.gz'))
    expect(JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'))).toEqual(strokeFile())
    expect(loadStrokeData(NB, 'p-rt')).toEqual(strokeFile())
    expect(existsSync(`${path}.tmp`)).toBe(false)
  })

  it('returns null for a page that was never saved', () => {
    expect(loadStrokeData(NB, 'never-saved')).toBeNull()
    expect(loadStrokeData('nb-unknown', 'never-saved')).toBeNull()
  })

  it('reads the old uncompressed format', () => {
    mkdirSync(join(root, NB, 'pages'), { recursive: true })
    writeFileSync(join(root, NB, 'pages', 'page-p-old.json'), JSON.stringify(strokeFile()))
    expect(loadStrokeData(NB, 'p-old')).toEqual(strokeFile())
  })

  it('moves a truncated file aside and reports it instead of returning an empty page', () => {
    const path = saveStrokeData(NB, 'p-bad', strokeFile())
    const bytes = readFileSync(path)
    writeFileSync(path, bytes.subarray(0, bytes.length - 8))

    let error: unknown
    try { loadStrokeData(NB, 'p-bad') } catch (e) { error = e }
    expect(error).toBeInstanceOf(CorruptStrokeFileError)
    const backup = (error as CorruptStrokeFileError).backupPath
    expect(existsSync(path)).toBe(false)
    expect(existsSync(backup)).toBe(true)
    expect(backup.startsWith(`${path}.corrupt-`)).toBe(true)

    // The page now loads as empty and can be saved again without touching the backup
    expect(loadStrokeData(NB, 'p-bad')).toBeNull()
    saveStrokeData(NB, 'p-bad', strokeFile())
    expect(existsSync(backup)).toBe(true)
  })

  it('treats valid gzip with the wrong content as corrupt', () => {
    mkdirSync(join(root, NB, 'pages'), { recursive: true })
    writeFileSync(join(root, NB, 'pages', 'page-p-shape.json.gz'), gzipSync(Buffer.from('{"strokes": 5}')))
    expect(() => loadStrokeData(NB, 'p-shape')).toThrow(CorruptStrokeFileError)
  })
})

describe('thumbnails', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')

  it('saves a JPEG given as a data URL or as bare base64', () => {
    const a = saveThumbnail(NB, 'p-t1', `data:image/jpeg;base64,${jpeg}`)
    const b = saveThumbnail(NB, 'p-t2', jpeg)
    expect(a).toBe(join(root, NB, 'thumbnails', 'thumb-p-t1.jpg'))
    expect([...readFileSync(a)]).toEqual([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
    expect(readFileSync(b).equals(readFileSync(a))).toBe(true)
  })

  it('refuses data that is not a JPEG', () => {
    const html = Buffer.from('<script>alert(1)</script>').toString('base64')
    expect(() => saveThumbnail(NB, 'p-t3', `data:image/jpeg;base64,${html}`)).toThrow(/not a JPEG/)
    expect(existsSync(join(root, NB, 'thumbnails', 'thumb-p-t3.jpg'))).toBe(false)
  })
})

describe('imports', () => {
  it('copies images into the notebook assets with a generated name', () => {
    const dest = importImage(NB, join(outside, 'photo.png'))
    expect(dirname(dest)).toBe(join(root, NB, 'assets'))
    expect(dest).toMatch(/img-[0-9a-f-]{36}\.png$/)
    expect(readFileSync(dest, 'utf8')).toBe('not really a png')
    expect(isInsideDataDir(dest)).toBe(true)
  })

  it('refuses files that are not images by extension', () => {
    expect(() => importImage(NB, join(outside, 'secret.txt'))).toThrow(/Unsupported image type/)
    expect(() => saveImageFromBuffer(NB, new Uint8Array([1]), 'exe')).toThrow(/Unsupported image type/)
    expect(() => saveImageFromBuffer(NB, new Uint8Array([1]), '../../x')).toThrow(/Unsupported image type/)
  })

  it('saves pasted image bytes', () => {
    const dest = saveImageFromBuffer(NB, new Uint8Array([9, 8, 7]), 'PNG')
    expect(dest).toMatch(/img-[0-9a-f-]{36}\.png$/)
    expect([...readFileSync(dest)]).toEqual([9, 8, 7])
  })

  it('copies a PDF under a generated name, ignoring the source file name', () => {
    const dest = importPDF(NB, join(outside, 'doc.pdf'))
    expect(dest).toMatch(/assets[\\/][0-9a-f-]{36}\.pdf$/)
    expect(readFileSync(dest, 'utf8')).toBe('%PDF-1.4')
  })

  it('fileExt lower-cases and drops the dot', () => {
    expect(fileExt('/a/b/Photo.JPG')).toBe('jpg')
    expect(fileExt('/a/b/noext')).toBe('')
  })
})

describe('deletion', () => {
  it('removes a page file and thumbnail but keeps shared assets', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff]).toString('base64')
    const page = saveStrokeData('nb-del', 'p1', strokeFile())
    const thumb = saveThumbnail('nb-del', 'p1', jpeg)
    const asset = saveImageFromBuffer('nb-del', new Uint8Array([1]), 'png')
    deletePageFiles('nb-del', 'p1')
    expect(existsSync(page)).toBe(false)
    expect(existsSync(thumb)).toBe(false)
    expect(existsSync(asset)).toBe(true)
    // deleting again is not an error
    deletePageFiles('nb-del', 'p1')
  })

  it('removes a whole notebook directory and nothing else', () => {
    saveStrokeData('nb-gone', 'p1', strokeFile())
    saveStrokeData('nb-stays', 'p1', strokeFile())
    deleteNotebookFiles('nb-gone')
    expect(existsSync(join(root, 'nb-gone'))).toBe(false)
    expect(existsSync(join(root, 'nb-stays'))).toBe(true)
  })
})
