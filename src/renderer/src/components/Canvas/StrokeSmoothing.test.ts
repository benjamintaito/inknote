import { describe, expect, it } from 'vitest'
import { smoothPoints } from './StrokeSmoothing'
import { pt } from '../../test-helpers'

describe('smoothPoints', () => {
  it('returns short inputs unchanged', () => {
    expect(smoothPoints([])).toEqual([])
    const one = [pt(1, 2)]
    expect(smoothPoints(one)).toBe(one)
  })

  it('keeps two points as two points (only pressure is averaged)', () => {
    const out = smoothPoints([pt(0, 0, 0.2), pt(10, 0, 0.8)])
    expect(out).toHaveLength(2)
    expect(out.map((p) => [p.x, p.y])).toEqual([[0, 0], [10, 0]])
    expect(out[0].pressure).toBeCloseTo(0.5)
    expect(out[1].pressure).toBeCloseTo(0.5)
  })

  it('passes through every input point (Catmull-Rom interpolates, it does not approximate)', () => {
    const input = [pt(0, 0), pt(20, 10), pt(40, -5), pt(60, 30)]
    const out = smoothPoints(input)
    for (const p of input) {
      expect(out.some((q) => Math.abs(q.x - p.x) < 1e-9 && Math.abs(q.y - p.y) < 1e-9)).toBe(true)
    }
    expect(out[0]).toMatchObject({ x: 0, y: 0 })
    expect(out[out.length - 1]).toMatchObject({ x: 60, y: 30 })
  })

  it('adds roughly one sample per 4 px of segment length', () => {
    const out = smoothPoints([pt(0, 0), pt(40, 0), pt(80, 0)])
    // 2 segments of 40 px → 10 steps each, plus the first point
    expect(out).toHaveLength(21)
  })

  it('keeps collinear input on its line', () => {
    const out = smoothPoints([pt(0, 0), pt(10, 10), pt(20, 20), pt(30, 30)])
    for (const p of out) expect(p.y).toBeCloseTo(p.x, 6)
    // and moving forward monotonically
    for (let i = 1; i < out.length; i++) expect(out[i].x).toBeGreaterThanOrEqual(out[i - 1].x - 1e-9)
  })

  it('smooths a pressure spike with a 3-point moving average', () => {
    const out = smoothPoints([pt(0, 0, 0.2), pt(2, 0, 0.2), pt(4, 0, 1), pt(6, 0, 0.2), pt(8, 0, 0.2)])
    const atSpike = out.find((p) => Math.abs(p.x - 4) < 1e-9)!
    expect(atSpike.pressure).toBeCloseTo((0.2 + 1 + 0.2) / 3)
    expect(Math.max(...out.map((p) => p.pressure))).toBeLessThan(0.6)
  })

  it('interpolates timestamps monotonically and never produces NaN', () => {
    const input = [pt(0, 0, 0.5, 0), pt(0, 0, 0.5, 8), pt(30, 5, 0.6, 16), pt(30, 5, 0.6, 24), pt(50, 50, 0.7, 32)]
    const out = smoothPoints(input)
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i].x) && Number.isFinite(out[i].y) && Number.isFinite(out[i].pressure)).toBe(true)
      if (i > 0) expect(out[i].timestamp).toBeGreaterThanOrEqual(out[i - 1].timestamp)
    }
  })

  it('does not mutate its input', () => {
    const input = [pt(0, 0, 0.1), pt(10, 0, 0.9), pt(20, 0, 0.1)]
    const copy = structuredClone(input)
    smoothPoints(input)
    expect(input).toEqual(copy)
  })
})
