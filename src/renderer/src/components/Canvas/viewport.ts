import type { Viewport } from '@shared/types'

/**
 * Viewport math.
 *
 * The page canvases keep a fixed backing-store size (page pixels) and are
 * positioned with `translate(offsetX, offsetY) scale(scale)` from the top-left
 * corner of their container. "Screen" coordinates below are CSS pixels
 * relative to that container, so none of this depends on devicePixelRatio.
 */

export const MIN_SCALE = 0.05
export const MAX_SCALE = 8

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

/** Container-relative screen point → page (canvas) coordinates. */
export function screenToCanvas(vp: Viewport, sx: number, sy: number): [number, number] {
  return [(sx - vp.offsetX) / vp.scale, (sy - vp.offsetY) / vp.scale]
}

/** Page (canvas) coordinates → container-relative screen point. */
export function canvasToScreen(vp: Viewport, cx: number, cy: number): [number, number] {
  return [cx * vp.scale + vp.offsetX, cy * vp.scale + vp.offsetY]
}

/** Zoom by `factor` keeping the page point under (sx, sy) fixed on screen. */
export function zoomAtPoint(vp: Viewport, sx: number, sy: number, factor: number): Viewport {
  const scale = clampScale(vp.scale * factor)
  const ratio = scale / vp.scale
  return {
    scale,
    offsetX: sx - ratio * (sx - vp.offsetX),
    offsetY: sy - ratio * (sy - vp.offsetY),
  }
}

/** Fit a page into the container, centred, leaving a small margin. */
export function fitToContainer(
  containerW: number,
  containerH: number,
  pageW: number,
  pageH: number,
  margin = 0.92
): Viewport {
  const scale = clampScale(Math.min(containerW / pageW, containerH / pageH) * margin)
  return {
    scale,
    offsetX: (containerW - pageW * scale) / 2,
    offsetY: (containerH - pageH * scale) / 2,
  }
}

/** CSS transform that applies the viewport to a canvas with `transform-origin: top left`. */
export function viewportTransform(vp: Viewport): string {
  return `translate(${vp.offsetX}px, ${vp.offsetY}px) scale(${vp.scale})`
}
