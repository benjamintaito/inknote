import { describe, expect, it } from 'vitest'
import { distSqToSegment, hitTestStroke, splitStroke } from './eraser'
import { pt, stroke } from '../../test-helpers'

const ids = () => {
  let n = 0
  return () => `f${++n}`
}

describe('distSqToSegment', () => {
  it('measures to the nearest point of the segment, not of the infinite line', () => {
    const a = pt(0, 0), b = pt(10, 0)
    expect(distSqToSegment(5, 3, a, b)).toBeCloseTo(9)
    expect(distSqToSegment(-4, 3, a, b)).toBeCloseTo(25)
    expect(distSqToSegment(13, 4, a, b)).toBeCloseTo(25)
  })

  it('handles a zero-length segment', () => {
    expect(distSqToSegment(3, 4, pt(0, 0), pt(0, 0))).toBeCloseTo(25)
  })
})

describe('hitTestStroke', () => {
  it('hits a long two-point line between its samples', () => {
    // Regression: the test used to look at sample points only, so a straight
    // line could not be erased except near its ends.
    const line = stroke([pt(0, 0), pt(1000, 0)], { baseWidth: 2 })
    expect(hitTestStroke(line, 500, 3, 5)).toBe(true)
    expect(hitTestStroke(line, 500, 20, 5)).toBe(false)
  })

  it('adds half the stroke width to the eraser radius', () => {
    const thick = stroke([pt(0, 0), pt(100, 0)], { baseWidth: 20 })
    expect(hitTestStroke(thick, 50, 14, 5)).toBe(true)   // 14 ≤ 5 + 10
    expect(hitTestStroke(thick, 50, 16, 5)).toBe(false)
  })

  it('handles dots and empty strokes', () => {
    expect(hitTestStroke(stroke([pt(10, 10)], { baseWidth: 2 }), 12, 10, 2)).toBe(true)
    expect(hitTestStroke(stroke([pt(10, 10)], { baseWidth: 2 }), 30, 10, 2)).toBe(false)
    expect(hitTestStroke(stroke([]), 0, 0, 100)).toBe(false)
  })
})

describe('splitStroke', () => {
  const line = () => stroke([pt(0, 0), pt(10, 0), pt(20, 0), pt(30, 0), pt(40, 0), pt(50, 0), pt(60, 0)])

  it('returns the same stroke object when nothing is erased', () => {
    const s = line()
    const out = splitStroke(s, 30, 100, 5, ids())
    expect(out).toHaveLength(1)
    expect(out[0]).toBe(s)
  })

  it('cuts a stroke in two around the erased points, with fresh ids', () => {
    const s = line()
    const out = splitStroke(s, 30, 0, 6, ids())
    expect(out.map((f) => f.points.map((p) => p.x))).toEqual([[0, 10, 20], [40, 50, 60]])
    expect(out.map((f) => f.id)).toEqual(['f1', 'f2'])
    expect(out.every((f) => f.color === s.color && f.baseWidth === s.baseWidth && f.tool === s.tool)).toBe(true)
  })

  it('drops fragments that are left with a single point', () => {
    const out = splitStroke(line(), 10, 0, 6, ids())
    // point 10 erased → [0] alone is dropped, [20..60] survives
    expect(out.map((f) => f.points.map((p) => p.x))).toEqual([[20, 30, 40, 50, 60]])
  })

  it('returns nothing when the whole stroke is inside the eraser', () => {
    expect(splitStroke(line(), 30, 0, 100, ids())).toEqual([])
  })

  it('cuts between two samples when the eraser crosses the segment without touching a sample', () => {
    const sparse = stroke([pt(0, 0), pt(100, 0), pt(200, 0), pt(300, 0)])
    const out = splitStroke(sparse, 150, 0, 5, ids())
    expect(out.map((f) => f.points.map((p) => p.x))).toEqual([[0, 100], [200, 300]])
  })

  it('does not mutate the original stroke', () => {
    const s = line()
    const before = structuredClone(s)
    splitStroke(s, 30, 0, 6, ids())
    expect(s).toEqual(before)
  })
})
