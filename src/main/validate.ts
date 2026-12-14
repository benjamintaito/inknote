/**
 * validate.ts — Runtime checks for data that crosses the IPC boundary.
 *
 * The renderer is treated as untrusted: every handler argument is checked
 * here before it reaches the database or the filesystem.
 */

import type { PageImage, PageTemplate, Point, PressureCurve, Stroke, StrokeFile, ToolType } from '../shared/types.js'

export class ValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

const fail = (what: string): never => {
  throw new ValidationError(`Invalid IPC argument: ${what}`)
}

// ── Primitives ─────────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9-]{1,64}$/
const COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/

export const MAX_NAME_LENGTH = 200
export const MAX_OCR_TEXT_LENGTH = 1_000_000
export const MAX_STROKES_PER_PAGE = 50_000
export const MAX_POINTS_PER_STROKE = 100_000
export const MAX_IMAGES_PER_PAGE = 500
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024
export const MAX_PDF_BYTES = 512 * 1024 * 1024
export const MAX_PAGE_SIDE = 20_000

const TEMPLATES: readonly PageTemplate[] = ['blank', 'lined', 'dotted', 'grid', 'pdf']
const TOOLS: readonly ToolType[] = ['pen', 'pencil', 'fountain', 'highlighter', 'watercolor', 'eraser']
const CURVES: readonly PressureCurve[] = ['linear', 'smooth', 'firm']

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value)
}

export function asObject(value: unknown, what = 'payload'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${what} must be an object`)
  return value as Record<string, unknown>
}

export function asId(value: unknown, what = 'id'): string {
  if (!isId(value)) fail(`${what} is not a valid id`)
  return value as string
}

export function asNullableId(value: unknown, what = 'id'): string | null {
  return value === null || value === undefined ? null : asId(value, what)
}

export function asString(value: unknown, what: string, maxLength: number): string {
  if (typeof value !== 'string') fail(`${what} must be a string`)
  const s = value as string
  if (s.length > maxLength) fail(`${what} is too long`)
  return s
}

/** A non-empty, trimmed display name (notebook, folder, category). */
export function asName(value: unknown, what = 'name'): string {
  const s = asString(value, what, MAX_NAME_LENGTH).trim()
  if (!s) fail(`${what} is empty`)
  return s
}

export function asColor(value: unknown, what = 'color'): string {
  if (typeof value !== 'string' || !COLOR_RE.test(value)) fail(`${what} must be a hex color`)
  return value as string
}

export function asTemplate(value: unknown): PageTemplate {
  if (!TEMPLATES.includes(value as PageTemplate)) fail('unknown page template')
  return value as PageTemplate
}

export function asNumber(value: unknown, what: string, min = -1e9, max = 1e9): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${what} must be a number between ${min} and ${max}`)
  }
  return value as number
}

/** Binary payloads arrive as Uint8Array (or Buffer) through structured clone. */
export function asBytes(value: unknown, what: string, maxBytes: number): Uint8Array {
  if (!(value instanceof Uint8Array)) fail(`${what} must be binary data`)
  const bytes = value as Uint8Array
  if (bytes.byteLength === 0) fail(`${what} is empty`)
  if (bytes.byteLength > maxBytes) fail(`${what} is too large`)
  return bytes
}

// ── Stroke file ────────────────────────────────────────────────────────────────

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * Points are sanitised rather than rejected: a single bad sample (NaN from a
 * digitizer glitch, say) must not make the whole page impossible to save.
 * A point without usable coordinates is dropped.
 */
function asPoint(value: unknown): Point | null {
  if (typeof value !== 'object' || value === null) return null
  const p = value as Record<string, unknown>
  if (!finite(p.x) || !finite(p.y)) return null
  const point: Point = {
    x:         p.x,
    y:         p.y,
    pressure:  finite(p.pressure) ? p.pressure : 0.5,
    timestamp: finite(p.timestamp) ? p.timestamp : 0,
  }
  if (finite(p.tiltX)) point.tiltX = p.tiltX
  if (finite(p.tiltY)) point.tiltY = p.tiltY
  return point
}

function asStroke(value: unknown): Stroke {
  const s = asObject(value, 'stroke')
  if (!Array.isArray(s.points) || s.points.length > MAX_POINTS_PER_STROKE) fail('stroke.points')
  if (!TOOLS.includes(s.tool as ToolType)) fail('stroke.tool')
  if (!CURVES.includes(s.pressureCurve as PressureCurve)) fail('stroke.pressureCurve')
  return {
    id:            asId(s.id, 'stroke.id'),
    points:        (s.points as unknown[]).map(asPoint).filter((p): p is Point => p !== null),
    tool:          s.tool as ToolType,
    color:         asColor(s.color, 'stroke.color'),
    baseWidth:     asNumber(s.baseWidth, 'stroke.baseWidth', 0, 1000),
    opacity:       asNumber(s.opacity, 'stroke.opacity', 0, 1),
    pressureCurve: s.pressureCurve as PressureCurve,
    timestamp:     asNumber(s.timestamp, 'stroke.timestamp', -1e15, 1e15),
  }
}

/**
 * Rebuild the stroke list from plain validated fields. Unknown properties are
 * dropped, so nothing unexpected is written to disk.
 */
export function asStrokes(value: unknown): Stroke[] {
  if (!Array.isArray(value) || value.length > MAX_STROKES_PER_PAGE) fail('strokes')
  return (value as unknown[]).map(asStroke)
}

/**
 * Validate inserted images. `isAllowedSrc` decides whether an image path may be
 * stored (the caller confines it to the notebook data directory).
 */
export function asImages(value: unknown, isAllowedSrc: (src: string) => boolean): PageImage[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_IMAGES_PER_PAGE) fail('images')
  return (value as unknown[]).map((raw) => {
    const i = asObject(raw, 'image')
    const src = asString(i.src, 'image.src', 4096)
    if (!isAllowedSrc(src)) fail('image.src is outside the data directory')
    if (typeof i.locked !== 'boolean') fail('image.locked')
    return {
      id:             asId(i.id, 'image.id'),
      src,
      x:              asNumber(i.x, 'image.x'),
      y:              asNumber(i.y, 'image.y'),
      width:          asNumber(i.width, 'image.width', 0, 1e6),
      height:         asNumber(i.height, 'image.height', 0, 1e6),
      originalWidth:  asNumber(i.originalWidth, 'image.originalWidth', 0, 1e6),
      originalHeight: asNumber(i.originalHeight, 'image.originalHeight', 0, 1e6),
      rotation:       asNumber(i.rotation, 'image.rotation', -1e6, 1e6),
      opacity:        asNumber(i.opacity, 'image.opacity', 0, 1),
      locked:         i.locked as boolean,
      zIndex:         asNumber(i.zIndex, 'image.zIndex', -1e6, 1e6),
    }
  })
}

export function asPageMetadata(value: unknown): StrokeFile['metadata'] {
  const m = asObject(value, 'metadata')
  return {
    template: asTemplate(m.template),
    width:    asNumber(m.width, 'metadata.width', 1, MAX_PAGE_SIDE),
    height:   asNumber(m.height, 'metadata.height', 1, MAX_PAGE_SIDE),
  }
}

/**
 * Shape check for a stroke file read back from disk. Returns null when the
 * content is not a usable stroke file (truncated, hand-edited, wrong schema).
 */
export function parseStrokeFile(json: string): StrokeFile | null {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null) return null
  const file = data as Partial<StrokeFile>
  if (!Array.isArray(file.strokes)) return null
  if (file.images !== undefined && !Array.isArray(file.images)) return null
  if (!file.strokes.every((s) => s !== null && typeof s === 'object' && Array.isArray(s.points))) return null
  return file as StrokeFile
}
