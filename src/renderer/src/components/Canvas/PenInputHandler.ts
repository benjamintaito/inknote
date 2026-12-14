import type { PalmRejection } from './PalmRejection'

export interface RawPoint {
  /** Container-relative coordinates (CSS px) */
  x: number
  y: number
  pressure: number
  tiltX: number
  tiltY: number
  pointerType: string
  pointerId: number
  timestamp: number
  /** True when the stroke was started with the stylus eraser (tail button or inverted pen). */
  eraser: boolean
}

export interface PenInputHandlerOptions {
  onStrokeStart: (point: RawPoint) => void
  onStrokeMove: (point: RawPoint) => void
  onStrokeEnd: (point: RawPoint) => void
}

/** Pointer Events: `button` 5 / `buttons` bit 32 is the pen eraser. */
const PEN_ERASER_BUTTON = 5
const PEN_ERASER_BUTTONS = 32

/**
 * PenInputHandler — low-latency Pointer Events capture for pen and mouse.
 *
 * Attaches to a container element (no CSS transform expected on it) and
 * reports strokes in container-relative coordinates. Touch is ignored here:
 * fingers pan and zoom (see TouchGestureHandler), they never draw.
 *
 * - One stroke at a time: the first pen/mouse contact owns the stroke until it
 *   lifts; other pointers are ignored meanwhile.
 * - The pointer is captured, so the stroke continues outside the element.
 * - pointermove batches are expanded with getCoalescedEvents(), so fast
 *   strokes keep every sample the digitizer produced.
 * - Each stroke event is fed to PalmRejection, which uses it to ignore touch
 *   while the pen is in use.
 */
export class PenInputHandler {
  private readonly el: HTMLElement
  private readonly opts: PenInputHandlerOptions
  private readonly palm: PalmRejection | null
  private activePointerId: number | null = null
  private activeIsEraser = false

  constructor(element: HTMLElement, options: PenInputHandlerOptions, palmRejection?: PalmRejection) {
    this.el = element
    this.opts = options
    this.palm = palmRejection ?? null
    this.attach()
  }

  // ── Coordinate extraction ──────────────────────────────────────────────────

  private toRaw(e: PointerEvent, rect: DOMRect): RawPoint {
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      // Mice report 0.5 while pressed; some digitizers report 0 on the first
      // sample and on pointerup. Treat "no pressure" as a medium press.
      pressure: e.pressure > 0 ? e.pressure : 0.5,
      tiltX: e.tiltX ?? 0,
      tiltY: e.tiltY ?? 0,
      pointerType: e.pointerType,
      pointerId: e.pointerId,
      timestamp: e.timeStamp,
      eraser: this.activeIsEraser,
    }
  }

  // ── Event handlers ─────────────────────────────────────────────────────────

  private readonly onDown = (e: PointerEvent): void => {
    // Only pen/mouse can start strokes — touch is handled by TouchGestureHandler
    if (e.pointerType === 'touch') return
    // Mouse: only the primary button draws (right-click is for context menus)
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // Only start a new stroke when idle
    if (this.activePointerId !== null) return
    this.palm?.shouldProcess(e)

    e.preventDefault()
    this.activePointerId = e.pointerId
    this.activeIsEraser =
      e.pointerType === 'pen' &&
      (e.button === PEN_ERASER_BUTTON || (e.buttons & PEN_ERASER_BUTTONS) !== 0)
    // Capture so we keep receiving events even if the pointer leaves the element
    try { this.el.setPointerCapture(e.pointerId) } catch { /* pointer already gone */ }
    this.opts.onStrokeStart(this.toRaw(e, this.el.getBoundingClientRect()))
  }

  private readonly onMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return
    this.palm?.shouldProcess(e)
    e.preventDefault()

    // getCoalescedEvents returns the samples the browser merged into this
    // event (one event per frame, but the digitizer reports far more often).
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
    const events = coalesced.length > 0 ? coalesced : [e]

    const rect = this.el.getBoundingClientRect()
    for (const ev of events) this.opts.onStrokeMove(this.toRaw(ev, rect))
  }

  private readonly onEnd = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return
    this.palm?.shouldProcess(e) // keeps the pen-down state consistent
    if (e.type === 'pointerup') e.preventDefault()
    const point = this.toRaw(e, this.el.getBoundingClientRect())
    this.activePointerId = null
    this.activeIsEraser = false
    this.opts.onStrokeEnd(point)
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  private attach(): void {
    const opt: AddEventListenerOptions = { passive: false }
    this.el.addEventListener('pointerdown', this.onDown, opt)
    this.el.addEventListener('pointermove', this.onMove, opt)
    this.el.addEventListener('pointerup', this.onEnd, opt)
    this.el.addEventListener('pointercancel', this.onEnd, opt)
  }

  dispose(): void {
    this.el.removeEventListener('pointerdown', this.onDown)
    this.el.removeEventListener('pointermove', this.onMove)
    this.el.removeEventListener('pointerup', this.onEnd)
    this.el.removeEventListener('pointercancel', this.onEnd)
    if (this.activePointerId !== null) {
      try { this.el.releasePointerCapture(this.activePointerId) } catch { /* noop */ }
      this.activePointerId = null
      this.palm?.reset()
    }
  }
}
