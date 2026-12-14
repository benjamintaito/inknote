import type { Point } from '@shared/types'

/** Distance between samples of a straight-line stroke, in canvas px. */
const LINE_SAMPLE_SPACING = 6
const MAX_LINE_SAMPLES = 2000

export interface LineEnd {
  x: number
  y: number
  pressure: number
  timestamp: number
}

/**
 * Sample a straight line from `a` to `b`. The number of points grows with the
 * length, so the line renders and erases like a hand-drawn stroke of the same
 * size. Pressure and time are interpolated linearly. Always returns ≥ 2 points.
 */
export function interpolateLine(a: LineEnd, b: LineEnd): Point[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const n = Math.max(1, Math.min(MAX_LINE_SAMPLES, Math.ceil(length / LINE_SAMPLE_SPACING)))
  const pts: Point[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    pts.push({
      x:         a.x + (b.x - a.x) * t,
      y:         a.y + (b.y - a.y) * t,
      pressure:  a.pressure + (b.pressure - a.pressure) * t,
      tiltX:     0,
      tiltY:     0,
      timestamp: a.timestamp + (b.timestamp - a.timestamp) * t,
    })
  }
  return pts
}

/** Snap the end point to the nearest multiple of 45° around (x1, y1), keeping the length. */
export function snapAngle(x1: number, y1: number, x2: number, y2: number): [number, number] {
  const dx = x2 - x1
  const dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (dist === 0) return [x2, y2]
  const snapped = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  return [x1 + dist * Math.cos(snapped), y1 + dist * Math.sin(snapped)]
}
