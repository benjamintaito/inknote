import { describe, expect, it } from 'vitest'
import { interpolateLine, snapAngle } from './lineTool'

describe('interpolateLine', () => {
  const a = { x: 0, y: 0, pressure: 0.2, timestamp: 100 }

  it('starts and ends exactly on the given points', () => {
    const pts = interpolateLine(a, { x: 300, y: 400, pressure: 0.8, timestamp: 200 })
    expect(pts[0]).toMatchObject({ x: 0, y: 0, pressure: 0.2, timestamp: 100 })
    expect(pts[pts.length - 1]).toMatchObject({ x: 300, y: 400, pressure: 0.8, timestamp: 200 })
  })

  it('samples in proportion to the length, so long lines stay erasable', () => {
    const short = interpolateLine(a, { x: 30, y: 0, pressure: 0.2, timestamp: 100 })
    const long = interpolateLine(a, { x: 3000, y: 0, pressure: 0.2, timestamp: 100 })
    expect(long.length).toBeGreaterThan(short.length * 20)
    for (let i = 1; i < long.length; i++) expect(long[i].x - long[i - 1].x).toBeLessThanOrEqual(6 + 1e-9)
  })

  it('interpolates pressure and time linearly', () => {
    const pts = interpolateLine(a, { x: 600, y: 0, pressure: 0.8, timestamp: 300 })
    const mid = pts[(pts.length - 1) / 2]
    expect(mid.x).toBeCloseTo(300)
    expect(mid.pressure).toBeCloseTo(0.5)
    expect(mid.timestamp).toBeCloseTo(200)
  })

  it('returns two points for a zero-length line (no division by zero)', () => {
    const pts = interpolateLine(a, { ...a })
    expect(pts).toHaveLength(2)
    expect(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true)
  })

  it('caps the number of samples', () => {
    expect(interpolateLine(a, { x: 1e7, y: 0, pressure: 0.2, timestamp: 100 }).length).toBeLessThanOrEqual(2001)
  })
})

describe('snapAngle', () => {
  it('snaps to the nearest multiple of 45° and keeps the length', () => {
    const [x, y] = snapAngle(0, 0, 100, 8)
    expect(x).toBeCloseTo(Math.hypot(100, 8))
    expect(y).toBeCloseTo(0)

    const [dx, dy] = snapAngle(10, 10, 60, 55)
    expect(dx - 10).toBeCloseTo(dy - 10)
    expect(Math.hypot(dx - 10, dy - 10)).toBeCloseTo(Math.hypot(50, 45))
  })

  it('snaps upward lines to vertical', () => {
    const [x, y] = snapAngle(0, 0, 3, -80)
    expect(x).toBeCloseTo(0)
    expect(y).toBeCloseTo(-Math.hypot(3, 80))
  })

  it('leaves a zero-length line alone', () => {
    expect(snapAngle(5, 5, 5, 5)).toEqual([5, 5])
  })
})
