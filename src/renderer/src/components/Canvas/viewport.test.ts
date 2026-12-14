import { describe, expect, it } from 'vitest'
import {
  MAX_SCALE, MIN_SCALE, canvasToScreen, clampScale, fitToContainer, screenToCanvas, viewportTransform, zoomAtPoint,
} from './viewport'

describe('screenToCanvas / canvasToScreen', () => {
  const vp = { scale: 0.25, offsetX: 120, offsetY: -40 }

  it('maps the viewport origin to the page origin', () => {
    expect(screenToCanvas(vp, 120, -40)).toEqual([0, 0])
  })

  it('divides screen distances by the scale', () => {
    // 100 screen px to the right of the page origin at 25% zoom = 400 page px
    expect(screenToCanvas(vp, 220, 60)).toEqual([400, 400])
  })

  it('round-trips at several zoom levels', () => {
    for (const scale of [0.05, 0.37, 1, 2.5, 8]) {
      const v = { scale, offsetX: -313.5, offsetY: 77.25 }
      const [cx, cy] = screenToCanvas(v, 641, 359)
      const [sx, sy] = canvasToScreen(v, cx, cy)
      expect(sx).toBeCloseTo(641, 8)
      expect(sy).toBeCloseTo(359, 8)
    }
  })
})

describe('zoomAtPoint', () => {
  it('keeps the page point under the cursor fixed', () => {
    const vp = { scale: 0.5, offsetX: 30, offsetY: 60 }
    const before = screenToCanvas(vp, 400, 300)
    const zoomed = zoomAtPoint(vp, 400, 300, 1.8)
    const after = screenToCanvas(zoomed, 400, 300)
    expect(zoomed.scale).toBeCloseTo(0.9)
    expect(after[0]).toBeCloseTo(before[0], 8)
    expect(after[1]).toBeCloseTo(before[1], 8)
  })

  it('still keeps the anchor fixed when the scale is clamped', () => {
    const vp = { scale: 6, offsetX: -500, offsetY: -900 }
    const before = screenToCanvas(vp, 250, 250)
    const zoomed = zoomAtPoint(vp, 250, 250, 10)
    expect(zoomed.scale).toBe(MAX_SCALE)
    const after = screenToCanvas(zoomed, 250, 250)
    expect(after[0]).toBeCloseTo(before[0], 8)
    expect(after[1]).toBeCloseTo(before[1], 8)
  })

  it('zooming in then out by the inverse factor returns to the start', () => {
    const vp = { scale: 1, offsetX: 10, offsetY: 20 }
    const back = zoomAtPoint(zoomAtPoint(vp, 333, 222, 1.2), 333, 222, 1 / 1.2)
    expect(back.scale).toBeCloseTo(1)
    expect(back.offsetX).toBeCloseTo(10)
    expect(back.offsetY).toBeCloseTo(20)
  })
})

describe('clampScale', () => {
  it('limits the zoom range', () => {
    expect(clampScale(0)).toBe(MIN_SCALE)
    expect(clampScale(1000)).toBe(MAX_SCALE)
    expect(clampScale(1.5)).toBe(1.5)
  })
})

describe('fitToContainer', () => {
  it('fits a portrait A4 page by height and centres it', () => {
    const vp = fitToContainer(1000, 800, 2480, 3508)
    expect(vp.scale).toBeCloseTo((800 / 3508) * 0.92)
    // Centred: equal margins on both sides
    const [left, top] = canvasToScreen(vp, 0, 0)
    const [right, bottom] = canvasToScreen(vp, 2480, 3508)
    expect(left).toBeCloseTo(1000 - right)
    expect(top).toBeCloseTo(800 - bottom)
    expect(top).toBeGreaterThan(0)
  })

  it('fits a landscape page by width', () => {
    const vp = fitToContainer(1000, 800, 1684, 1190, 1)
    expect(vp.scale).toBeCloseTo(1000 / 1684)
    expect(vp.offsetX).toBeCloseTo(0)
  })
})

describe('viewportTransform', () => {
  it('translates first, then scales (origin top-left)', () => {
    expect(viewportTransform({ scale: 2, offsetX: 10, offsetY: -5 })).toBe('translate(10px, -5px) scale(2)')
  })
})
