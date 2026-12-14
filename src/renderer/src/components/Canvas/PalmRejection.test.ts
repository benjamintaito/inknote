import { describe, expect, it } from 'vitest'
import { PalmRejection, type PalmPointerEvent } from './PalmRejection'

function ev(pointerType: string, type: string, timeStamp: number, extra: Partial<PalmPointerEvent> = {}): PalmPointerEvent {
  return { pointerType, type, timeStamp, pointerId: 1, width: 20, height: 20, ...extra }
}

describe('PalmRejection', () => {
  it('accepts finger touches when no pen has been used', () => {
    const palm = new PalmRejection()
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 0))).toBe(true)
    expect(palm.shouldProcess(ev('touch', 'pointermove', 5))).toBe(true)
    expect(palm.shouldProcess(ev('touch', 'pointerup', 10))).toBe(true)
  })

  it('always accepts pen and mouse events', () => {
    const palm = new PalmRejection()
    expect(palm.shouldProcess(ev('pen', 'pointerdown', 0))).toBe(true)
    expect(palm.shouldProcess(ev('pen', 'pointermove', 1))).toBe(true)
    expect(palm.shouldProcess(ev('mouse', 'pointerdown', 2))).toBe(true)
    expect(palm.shouldProcess(ev('pen', 'pointerup', 3))).toBe(true)
  })

  it('rejects touch while the pen is down', () => {
    const palm = new PalmRejection()
    palm.shouldProcess(ev('pen', 'pointerdown', 1000))
    expect(palm.penDown).toBe(true)
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 5000, { pointerId: 7 }))).toBe(false)
  })

  it('rejects touch during the cooldown after the pen lifts, and accepts it afterwards', () => {
    const palm = new PalmRejection({ penCooldownMs: 500 })
    palm.shouldProcess(ev('pen', 'pointerdown', 1000))
    palm.shouldProcess(ev('pen', 'pointerup', 2000))
    expect(palm.penDown).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 2300, { pointerId: 2 }))).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 2501, { pointerId: 3 }))).toBe(true)
  })

  it('treats pointercancel like pointerup for the pen', () => {
    const palm = new PalmRejection({ penCooldownMs: 100 })
    palm.shouldProcess(ev('pen', 'pointerdown', 0))
    palm.shouldProcess(ev('pen', 'pointercancel', 10))
    expect(palm.penDown).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 500, { pointerId: 2 }))).toBe(true)
  })

  it('rejects a large contact (palm) in either dimension', () => {
    const palm = new PalmRejection({ maxTouchSize: 80 })
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 0, { pointerId: 1, width: 120, height: 30 }))).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 0, { pointerId: 2, width: 30, height: 95 }))).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 0, { pointerId: 3, width: 80, height: 80 }))).toBe(true)
  })

  it('keeps a rejected contact rejected until it lifts, even after the cooldown', () => {
    const palm = new PalmRejection({ penCooldownMs: 500 })
    palm.shouldProcess(ev('pen', 'pointerdown', 0))
    // Palm lands while writing
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 100, { pointerId: 9 }))).toBe(false)
    palm.shouldProcess(ev('pen', 'pointerup', 200))
    // Long after the pen lifted the same contact is still resting there
    expect(palm.shouldProcess(ev('touch', 'pointermove', 5000, { pointerId: 9 }))).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointerup', 5100, { pointerId: 9 }))).toBe(false)
    // A new contact with the same id is judged afresh
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 5200, { pointerId: 9 }))).toBe(true)
  })

  it('rejects an accepted touch once the pen comes down mid-gesture', () => {
    const palm = new PalmRejection()
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 0, { pointerId: 4 }))).toBe(true)
    palm.shouldProcess(ev('pen', 'pointerdown', 50))
    expect(palm.shouldProcess(ev('touch', 'pointermove', 60, { pointerId: 4 }))).toBe(false)
  })

  it('does not reject touches at start-up (time 0) before any pen event', () => {
    const palm = new PalmRejection({ penCooldownMs: 500 })
    expect(palm.shouldProcess(ev('touch', 'pointerdown', 10))).toBe(true)
  })

  it('reset() clears pen and contact state', () => {
    const palm = new PalmRejection()
    palm.shouldProcess(ev('pen', 'pointerdown', 0))
    palm.shouldProcess(ev('touch', 'pointerdown', 1, { pointerId: 5 }))
    palm.reset()
    expect(palm.penDown).toBe(false)
    expect(palm.shouldProcess(ev('touch', 'pointermove', 5000, { pointerId: 5 }))).toBe(true)
  })
})
