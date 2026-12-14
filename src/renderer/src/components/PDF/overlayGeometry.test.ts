import { describe, expect, it } from 'vitest'
import { annotationCanvasSize, normalizeRotation, overlayPlacement, pagePixelsToPoints } from './overlayGeometry'

/**
 * Where a point of the overlay image ends up in PDF user space. pdf-lib's
 * drawImage({x, y, width, height, rotate}) maps the image's unit square with
 * translate(x, y) · rotate(θ) · scale(width, height). (u, v) are fractions of
 * the image, origin at its bottom-left.
 */
function imageToUserSpace(p: ReturnType<typeof overlayPlacement>, u: number, v: number): [number, number] {
  const t = (p.rotation * Math.PI) / 180
  const lx = u * p.width
  const ly = v * p.height
  return [p.x + lx * Math.cos(t) - ly * Math.sin(t), p.y + lx * Math.sin(t) + ly * Math.cos(t)]
}

/**
 * Where a point of the *displayed* page (fractions, origin bottom-left of what
 * the viewer shows) lies in user space, for a page with clockwise /Rotate.
 */
function displayedToUserSpace(box: { x: number; y: number; width: number; height: number }, rotate: number, u: number, v: number): [number, number] {
  const { x, y, width: w, height: h } = box
  switch (rotate) {
    case 90:  return [x + w - v * w, y + u * h]
    case 180: return [x + w - u * w, y + h - v * h]
    case 270: return [x + v * w, y + h - u * h]
    default:  return [x + u * w, y + v * h]
  }
}

describe('normalizeRotation', () => {
  it('maps any multiple of 90 into 0..270', () => {
    expect(normalizeRotation(0)).toBe(0)
    expect(normalizeRotation(360)).toBe(0)
    expect(normalizeRotation(450)).toBe(90)
    expect(normalizeRotation(-90)).toBe(270)
    expect(normalizeRotation(-180)).toBe(180)
  })
})

describe('overlayPlacement', () => {
  const box = { x: 0, y: 0, width: 612, height: 792 }

  it('covers an unrotated page exactly', () => {
    expect(overlayPlacement(box, 0)).toEqual({ x: 0, y: 0, width: 612, height: 792, rotation: 0 })
  })

  it('swaps the size for quarter turns', () => {
    expect(overlayPlacement(box, 90)).toMatchObject({ width: 792, height: 612 })
    expect(overlayPlacement(box, 270)).toMatchObject({ width: 792, height: 612 })
    expect(overlayPlacement(box, 180)).toMatchObject({ width: 612, height: 792 })
  })

  it('puts every corner and an off-centre point of the annotation where the viewer showed it', () => {
    // Regression: annotations on rotated PDF pages were exported unrotated.
    const boxes = [box, { x: 30, y: 50, width: 400, height: 250 }]
    const samples: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1], [0.2, 0.7]]
    for (const b of boxes) {
      for (const rotate of [0, 90, 180, 270]) {
        const placement = overlayPlacement(b, rotate)
        for (const [u, v] of samples) {
          const got = imageToUserSpace(placement, u, v)
          const want = displayedToUserSpace(b, rotate, u, v)
          expect(got[0]).toBeCloseTo(want[0], 6)
          expect(got[1]).toBeCloseTo(want[1], 6)
        }
      }
    }
  })

  it('honours a crop box that does not start at the origin', () => {
    expect(overlayPlacement({ x: 30, y: 50, width: 400, height: 250 }, 0)).toMatchObject({ x: 30, y: 50 })
    expect(overlayPlacement({ x: 30, y: 50, width: 400, height: 250 }, 180)).toMatchObject({ x: 430, y: 300 })
  })
})

describe('annotationCanvasSize', () => {
  it('truncates like assigning a fractional size to a canvas', () => {
    expect(annotationCanvasSize(595.28, 841.89, 2)).toEqual({ width: 1190, height: 1683 })
  })
  it('never returns a zero-sized canvas', () => {
    expect(annotationCanvasSize(0.1, 0.1, 2)).toEqual({ width: 1, height: 1 })
  })
})

describe('pagePixelsToPoints', () => {
  it('converts A4 at 300 DPI to A4 in points', () => {
    expect(pagePixelsToPoints(2480)).toBe(595)
    expect(pagePixelsToPoints(3508)).toBe(842)
  })
})
