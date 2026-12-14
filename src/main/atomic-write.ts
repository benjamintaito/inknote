import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'fs'

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES'])

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Replace `targetPath` with `data` without ever leaving a half-written file.
 *
 * The data goes to `<target>.tmp`, is flushed to disk, and is then renamed over
 * the target. A crash at any point leaves either the old file or the new one.
 * On Windows the rename can fail briefly while an antivirus or indexer holds
 * the target open, so it is retried a few times.
 */
export function atomicWriteFileSync(targetPath: string, data: string | Uint8Array): void {
  const tmpPath = `${targetPath}.tmp`
  const fd = openSync(tmpPath, 'w')
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }

  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmpPath, targetPath)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? ''
      if (attempt >= 4 || !RETRYABLE.has(code)) {
        rmSync(tmpPath, { force: true })
        throw e
      }
      sleepSync(25 * (attempt + 1))
    }
  }
}
