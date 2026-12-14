import type { Point, Stroke } from '@shared/types'

export function pt(x: number, y: number, pressure = 0.5, timestamp = 0): Point {
  return { x, y, pressure, timestamp }
}

let counter = 0

export function stroke(points: Point[], overrides: Partial<Stroke> = {}): Stroke {
  return {
    id: `s${++counter}`,
    points,
    tool: 'pen',
    color: '#000000',
    baseWidth: 4,
    opacity: 1,
    pressureCurve: 'smooth',
    timestamp: 0,
    ...overrides,
  }
}
