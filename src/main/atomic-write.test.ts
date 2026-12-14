import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { atomicWriteFileSync } from './atomic-write'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'inknote-atomic-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('atomicWriteFileSync', () => {
  it('creates the file and leaves no temp file behind', () => {
    const target = join(dir, 'a.json')
    atomicWriteFileSync(target, '{"ok":true}')
    expect(readFileSync(target, 'utf8')).toBe('{"ok":true}')
    expect(readdirSync(dir)).toEqual(['a.json'])
  })

  it('replaces an existing file, including with shorter content', () => {
    const target = join(dir, 'a.bin')
    writeFileSync(target, Buffer.alloc(4096, 7))
    atomicWriteFileSync(target, new Uint8Array([1, 2, 3]))
    expect([...readFileSync(target)]).toEqual([1, 2, 3])
  })

  it('overwrites a stale temp file left by an interrupted write', () => {
    const target = join(dir, 'a.txt')
    writeFileSync(`${target}.tmp`, 'half-written garbage from a crash')
    atomicWriteFileSync(target, 'new')
    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(existsSync(`${target}.tmp`)).toBe(false)
  })

  it('keeps the old file and cleans up when the rename fails', () => {
    // Renaming a file over a non-empty directory fails on every platform
    const target = join(dir, 'occupied')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'precious')
    expect(() => atomicWriteFileSync(target, 'new')).toThrow()
    expect(readFileSync(join(target, 'keep.txt'), 'utf8')).toBe('precious')
    expect(existsSync(`${target}.tmp`)).toBe(false)
  })

  it('throws when the directory does not exist', () => {
    expect(() => atomicWriteFileSync(join(dir, 'missing', 'a.txt'), 'x')).toThrow()
  })
})
