import type { Point, Stroke } from '@shared/types'

/** Squared distance from point (px,py) to the segment a→b. */
export function distSqToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  // Degenerate segment: both ends are the same point
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq))
  const cx = a.x + t * dx
  const cy = a.y + t * dy
  return (px - cx) ** 2 + (py - cy) ** 2
}

/**
 * True if the eraser circle (cx, cy, radius) touches the stroke.
 *
 * The test runs against the segments between samples, not just the samples:
 * a long straight line has few points, and an eraser passing between two of
 * them must still hit it. The stroke's own half-width is added to the radius.
 */
export function hitTestStroke(stroke: Stroke, cx: number, cy: number, radius: number): boolean {
  const reach = radius + stroke.baseWidth / 2
  const r2 = reach * reach
  const pts = stroke.points
  if (pts.length === 0) return false
  if (pts.length === 1) return (pts[0].x - cx) ** 2 + (pts[0].y - cy) ** 2 <= r2
  for (let i = 1; i < pts.length; i++) {
    if (distSqToSegment(cx, cy, pts[i - 1], pts[i]) <= r2) return true
  }
  return false
}

/**
 * Area eraser: cut a stroke where the eraser circle passes over it.
 *
 * Points inside the circle are removed, and the stroke is also cut between two
 * consecutive points whose connecting segment crosses the circle. Fragments
 * need at least two points to survive. Returns the same stroke object, in a
 * one-element array, when nothing was erased.
 *
 * @param newId id generator for the resulting fragments
 */
export function splitStroke(
  stroke: Stroke,
  cx: number,
  cy: number,
  radius: number,
  newId: () => string
): Stroke[] {
  const r2 = radius * radius
  const fragments: Stroke[] = []
  let segment: Point[] = []
  let erased = false

  const flush = () => {
    if (segment.length >= 2) fragments.push({ ...stroke, id: newId(), points: segment })
    segment = []
  }

  for (const p of stroke.points) {
    if ((p.x - cx) ** 2 + (p.y - cy) ** 2 <= r2) {
      erased = true
      flush()
      continue
    }
    const prev = segment[segment.length - 1]
    if (prev && distSqToSegment(cx, cy, prev, p) <= r2) {
      erased = true
      flush()
    }
    segment.push(p)
  }

  if (!erased) return [stroke]
  flush()
  return fragments
}
