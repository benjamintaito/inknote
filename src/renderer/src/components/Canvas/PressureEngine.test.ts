import { describe, expect, it } from 'vitest'
import { getWidth } from './PressureEngine'

describe('getWidth', () => {
  it('maps full pressure to the base width on every curve', () => {
    for (const curve of ['linear', 'smooth', 'firm'] as const) {
      expect(getWidth(1, 10, curve)).toBeCloseTo(10)
    }
  })

  it('applies the curve exponents', () => {
    expect(getWidth(0.5, 10, 'linear')).toBeCloseTo(5)
    expect(getWidth(0.5, 10, 'smooth')).toBeCloseTo(10 * 0.5 ** 0.7)
    expect(getWidth(0.5, 10, 'firm')).toBeCloseTo(10 * 0.5 ** 1.3)
  })

  it('orders the curves: smooth is the thickest, firm the thinnest, at partial pressure', () => {
    const smooth = getWidth(0.4, 8, 'smooth')
    const linear = getWidth(0.4, 8, 'linear')
    const firm = getWidth(0.4, 8, 'firm')
    expect(smooth).toBeGreaterThan(linear)
    expect(linear).toBeGreaterThan(firm)
  })

  it('never lets a stroke vanish: the width floors at 15% of the base', () => {
    expect(getWidth(0, 10, 'linear')).toBeCloseTo(1.5)
    expect(getWidth(0.01, 10, 'firm')).toBeCloseTo(1.5)
  })

  it('clamps out-of-range pressure', () => {
    expect(getWidth(-3, 10, 'linear')).toBeCloseTo(1.5)
    expect(getWidth(7, 10, 'linear')).toBeCloseTo(10)
  })

  it('is monotonic in pressure', () => {
    for (const curve of ['linear', 'smooth', 'firm'] as const) {
      let prev = 0
      for (let p = 0; p <= 1.0001; p += 0.05) {
        const w = getWidth(p, 6, curve)
        expect(w).toBeGreaterThanOrEqual(prev)
        prev = w
      }
    }
  })

  it('defaults to the smooth curve', () => {
    expect(getWidth(0.3, 5)).toBe(getWidth(0.3, 5, 'smooth'))
  })
})
