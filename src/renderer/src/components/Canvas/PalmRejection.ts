/**
 * PalmRejection — decides whether a touch contact is a deliberate finger
 * gesture or a hand resting on the screen while writing with a stylus.
 *
 * Touch never draws ink in InkNote (only pen and mouse do), so what this
 * protects is the viewport: without it, a resting palm plus a stray knuckle
 * reads as a two-finger pan/zoom and the page jumps under the pen.
 *
 * Feed it every pen event of a stroke (down, move, up/cancel) and every touch
 * event, through shouldProcess().
 *
 * A touch event is rejected when
 *  1. the pen is currently down, or
 *  2. the pen touched the screen less than `penCooldownMs` ago (the hand is
 *     still resting between two strokes), or
 *  3. its contact area is larger than `maxTouchSize` in either dimension, or
 *  4. its pointerdown was rejected — the contact stays rejected until it lifts,
 *     so a palm cannot turn into a gesture half-way through.
 *
 * The class keeps no timers and reads time only from event timestamps, which
 * makes it deterministic and easy to test.
 */

/** The fields of a PointerEvent the filter looks at. */
export interface PalmPointerEvent {
  pointerType: string
  type: string
  pointerId: number
  width: number
  height: number
  timeStamp: number
}

export interface PalmRejectionOptions {
  /** ms after the last pen event during which touch is ignored. Default: 500 */
  penCooldownMs?: number
  /** Contact size (CSS px) above which a touch counts as a palm. Default: 80 */
  maxTouchSize?: number
}

export class PalmRejection {
  private isPenDown = false
  private lastPenEventMs = Number.NEGATIVE_INFINITY
  private readonly rejectedTouchIds = new Set<number>()
  private readonly cooldown: number
  private readonly maxSize: number

  constructor(options: PalmRejectionOptions = {}) {
    this.cooldown = options.penCooldownMs ?? 500
    this.maxSize = options.maxTouchSize ?? 80
  }

  /** True while the stylus is in contact with the screen. */
  get penDown(): boolean {
    return this.isPenDown
  }

  /** Returns true if this event should be PROCESSED (not rejected). */
  shouldProcess(e: PalmPointerEvent): boolean {
    const { pointerType, type, pointerId, width, height, timeStamp } = e

    // ── Pen: always processed; just track contact and time ───────────────────
    if (pointerType === 'pen') {
      this.lastPenEventMs = timeStamp
      if (type === 'pointerdown') this.isPenDown = true
      else if (type === 'pointerup' || type === 'pointercancel') this.isPenDown = false
      return true
    }

    // ── Mouse (and anything unknown): always processed ───────────────────────
    if (pointerType !== 'touch') return true

    // ── Touch ────────────────────────────────────────────────────────────────
    const ending = type === 'pointerup' || type === 'pointercancel'

    if (this.rejectedTouchIds.has(pointerId)) {
      if (ending) this.rejectedTouchIds.delete(pointerId)
      return false
    }

    const rejected =
      this.isPenDown ||
      timeStamp - this.lastPenEventMs < this.cooldown ||
      width > this.maxSize ||
      height > this.maxSize

    // Remember rejected contacts until they lift
    if (rejected && !ending) this.rejectedTouchIds.add(pointerId)
    return !rejected
  }

  /** Forget all contacts (e.g. when the window loses focus mid-gesture). */
  reset(): void {
    this.isPenDown = false
    this.rejectedTouchIds.clear()
  }
}
