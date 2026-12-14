import { describe, expect, it } from 'vitest'
import { predictNextPoints } from './PredictiveInk'
import { pt } from '../../test-helpers'

describe('predictNextPoints', () => {
  it('needs at least two points', () => {
    expect(predictNextPoints([])).toEqual([])
    expect(predictNextPoints([pt(0, 0)])).toEqual([])
  })

  it('returns nothing when the samples carry no time information', () => {
    expect(predictNextPoints([pt(0, 0, 0.5, 5), pt(10, 0, 0.5, 5), pt(20, 0, 0.5, 5)])).toEqual([])
  })

  it('extrapolates along the direction of travel with decaying steps', () => {
    // 1 px/ms to the right, sampled every 10 ms
    const pts = [pt(0, 0, 0.5, 0), pt(10, 0, 0.5, 10), pt(20, 0, 0.5, 20), pt(30, 0, 0.5, 30)]
    const [a, b] = predictNextPoints(pts)
    expect(a.x).toBeCloseTo(40)
    expect(a.y).toBeCloseTo(0)
    expect(a.timestamp).toBeCloseTo(40)
    // second step is damped by 0.55
    expect(b.x - a.x).toBeCloseTo(5.5)
    expect(b.timestamp).toBeCloseTo(50)
  })

  it('weights recent movement more than older movement', () => {
    // Moving right, then turning straight down on the last segment
    const pts = [pt(0, 0, 0.5, 0), pt(10, 0, 0.5, 10), pt(20, 0, 0.5, 20), pt(20, 10, 0.5, 30)]
    const [a] = predictNextPoints(pts)
    const dx = a.x - 20
    const dy = a.y - 10
    expect(dy).toBeGreaterThan(0)
    expect(dx).toBeGreaterThan(0)
    // last pair has weight 3 of 6, the two older pairs 1 and 2
    expect(dy).toBeCloseTo(dx)
  })

  it('only looks at the last four points', () => {
    const tail = [pt(0, 0, 0.5, 100), pt(0, 10, 0.5, 110), pt(0, 20, 0.5, 120), pt(0, 30, 0.5, 130)]
    const noisyHead = [pt(500, 500, 0.5, 0), pt(-300, 80, 0.5, 10)]
    expect(predictNextPoints([...noisyHead, ...tail])).toEqual(predictNextPoints(tail))
  })

  it('clamps the time step to 8–33 ms so slow sampling cannot overshoot', () => {
    // 1 px/ms but sampled every 100 ms: the step is capped at 33 ms
    const pts = [pt(0, 0, 0.5, 0), pt(100, 0, 0.5, 100), pt(200, 0, 0.5, 200)]
    const [a] = predictNextPoints(pts)
    expect(a.x).toBeCloseTo(233)
    expect(a.timestamp).toBeCloseTo(233)
  })

  it('carries the pressure and tilt of the last real point and honours count', () => {
    const pts = [pt(0, 0, 0.2, 0), { ...pt(5, 5, 0.9, 10), tiltX: 12, tiltY: -7 }]
    const out = predictNextPoints(pts, 3)
    expect(out).toHaveLength(3)
    for (const p of out) expect(p).toMatchObject({ pressure: 0.9, tiltX: 12, tiltY: -7 })
  })

  it('predicts no movement for a stationary pen', () => {
    const pts = [pt(7, 7, 0.5, 0), pt(7, 7, 0.5, 10), pt(7, 7, 0.5, 20)]
    for (const p of predictNextPoints(pts)) expect(p).toMatchObject({ x: 7, y: 7 })
  })
})
