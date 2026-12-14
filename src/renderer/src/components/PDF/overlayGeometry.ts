/**
 * Geometry for stamping an annotation image onto a PDF page.
 *
 * Annotations are drawn on the page as the viewer displays it: the crop box,
 * with the page's /Rotate applied. pdf-lib draws in unrotated user space, so
 * for a rotated page the image has to be rotated by the same angle and
 * anchored at the user-space point that ends up at the bottom-left corner of
 * the displayed page.
 */

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface OverlayPlacement {
  /** User-space position of the image's bottom-left corner */
  x: number
  y: number
  /** Size of the page as displayed (width/height swapped for 90°/270°), in points */
  width: number
  height: number
  /** Counter-clockwise rotation to apply to the image, in degrees: 0, 90, 180 or 270 */
  rotation: number
}

/** Normalise any /Rotate value to 0, 90, 180 or 270. */
export function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const a = ((Math.round(angle / 90) * 90) % 360 + 360) % 360
  return a as 0 | 90 | 180 | 270
}

export function overlayPlacement(cropBox: Box, pageRotation: number): OverlayPlacement {
  const rotation = normalizeRotation(pageRotation)
  const swap = rotation === 90 || rotation === 270
  const width  = swap ? cropBox.height : cropBox.width
  const height = swap ? cropBox.width  : cropBox.height
  const right = cropBox.x + cropBox.width
  const top   = cropBox.y + cropBox.height
  switch (rotation) {
    case 90:  return { x: right,     y: cropBox.y, width, height, rotation }
    case 180: return { x: right,     y: top,       width, height, rotation }
    case 270: return { x: cropBox.x, y: top,       width, height, rotation }
    default:  return { x: cropBox.x, y: cropBox.y, width, height, rotation }
  }
}

/**
 * Pixel size of the canvas the annotator used for a page of the given
 * displayed size (matches the pdf.js viewport at `renderScale`, whose
 * fractional size is truncated when assigned to canvas.width/height).
 */
export function annotationCanvasSize(displayWidth: number, displayHeight: number, renderScale: number) {
  return {
    width:  Math.max(1, Math.floor(displayWidth * renderScale)),
    height: Math.max(1, Math.floor(displayHeight * renderScale)),
  }
}

/** Point size of a non-PDF page whose stored size is in 300 DPI pixels. */
export function pagePixelsToPoints(px: number): number {
  return Math.round((px * 72) / 300)
}
