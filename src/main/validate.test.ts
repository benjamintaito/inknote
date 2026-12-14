import { describe, expect, it } from 'vitest'
import {
  ValidationError, asBytes, asColor, asId, asImages, asName, asNullableId, asNumber, asObject,
  asPageMetadata, asStrokes, asTemplate, isId, parseStrokeFile,
} from './validate'

const goodStroke = () => ({
  id: 'a1b2c3d4-0000-4000-8000-000000000000',
  points: [{ x: 1, y: 2, pressure: 0.5, timestamp: 10 }],
  tool: 'pen', color: '#112233', baseWidth: 4, opacity: 1, pressureCurve: 'smooth', timestamp: 1700000000000,
})

const goodImage = () => ({
  id: 'img-1', src: '/data/nb/assets/img-1.png', x: 0, y: 0, width: 10, height: 10,
  originalWidth: 10, originalHeight: 10, rotation: 0, opacity: 1, locked: false, zIndex: 0,
})

describe('ids', () => {
  it('accepts UUIDs and plain ids', () => {
    expect(isId('3f2b8c1e-9a4d-4e7f-b1c2-0123456789ab')).toBe(true)
    expect(asId('abc-123')).toBe('abc-123')
  })

  it('rejects anything that could change a path', () => {
    for (const bad of ['', '..', '../x', 'a/b', 'a\\b', 'a.b', 'a b', 'a\0b', 'C:', 'x'.repeat(65), 5, null, undefined, {}, ['a']]) {
      expect(isId(bad)).toBe(false)
      expect(() => asId(bad)).toThrow(ValidationError)
    }
  })

  it('asNullableId passes null through and still validates strings', () => {
    expect(asNullableId(null)).toBeNull()
    expect(asNullableId(undefined)).toBeNull()
    expect(asNullableId('ok')).toBe('ok')
    expect(() => asNullableId('../etc')).toThrow(ValidationError)
  })
})

describe('primitives', () => {
  it('asObject rejects arrays, null and primitives', () => {
    expect(asObject({ a: 1 })).toEqual({ a: 1 })
    for (const bad of [null, undefined, [], 'x', 3]) expect(() => asObject(bad)).toThrow(ValidationError)
  })

  it('asName trims and rejects empty or oversized names', () => {
    expect(asName('  Cálculo II  ')).toBe('Cálculo II')
    expect(() => asName('   ')).toThrow(ValidationError)
    expect(() => asName('x'.repeat(201))).toThrow(ValidationError)
    expect(() => asName(12)).toThrow(ValidationError)
  })

  it('asColor only accepts #rrggbb or #rrggbbaa', () => {
    expect(asColor('#A1b2C3')).toBe('#A1b2C3')
    expect(asColor('#A1b2C3ff')).toBe('#A1b2C3ff')
    for (const bad of ['red', '#fff', '#12345', 'url(x)', '#12345g', 7]) expect(() => asColor(bad)).toThrow(ValidationError)
  })

  it('asNumber rejects NaN, infinities, strings and out-of-range values', () => {
    expect(asNumber(3, 'n', 0, 5)).toBe(3)
    for (const bad of [NaN, Infinity, -Infinity, '3', null, 6, -1]) expect(() => asNumber(bad, 'n', 0, 5)).toThrow(ValidationError)
  })

  it('asTemplate only accepts known templates', () => {
    expect(asTemplate('grid')).toBe('grid')
    expect(() => asTemplate('hex')).toThrow(ValidationError)
  })

  it('asBytes requires non-empty binary data under the limit', () => {
    expect(asBytes(new Uint8Array([1, 2]), 'b', 10)).toHaveLength(2)
    expect(asBytes(Buffer.from('abc'), 'b', 10)).toHaveLength(3)
    expect(() => asBytes(new Uint8Array(0), 'b', 10)).toThrow(ValidationError)
    expect(() => asBytes(new Uint8Array(11), 'b', 10)).toThrow(ValidationError)
    expect(() => asBytes([1, 2, 3], 'b', 10)).toThrow(ValidationError)
    expect(() => asBytes('abc', 'b', 10)).toThrow(ValidationError)
  })
})

describe('asStrokes', () => {
  it('returns a clean copy and drops unknown properties', () => {
    const input = [{ ...goodStroke(), __proto__evil: 1, extra: 'x' }]
    const out = asStrokes(input)
    expect(out).toEqual([goodStroke()])
    expect(out[0]).not.toBe(input[0])
  })

  it('drops points with unusable coordinates instead of failing the save', () => {
    const s = goodStroke()
    s.points = [
      { x: 1, y: 2, pressure: 0.5, timestamp: 1 },
      { x: NaN, y: 2, pressure: 0.5, timestamp: 2 },
      { x: 3, y: Infinity, pressure: 0.5, timestamp: 3 },
      null as never,
      { x: 5, y: 6, pressure: NaN, timestamp: undefined as never },
    ]
    const [out] = asStrokes([s])
    expect(out.points).toEqual([
      { x: 1, y: 2, pressure: 0.5, timestamp: 1 },
      { x: 5, y: 6, pressure: 0.5, timestamp: 0 },
    ])
  })

  it('keeps finite tilt values only', () => {
    const s = goodStroke()
    s.points = [{ x: 1, y: 2, pressure: 0.5, timestamp: 1, tiltX: 30, tiltY: NaN } as never]
    expect(asStrokes([s])[0].points[0]).toEqual({ x: 1, y: 2, pressure: 0.5, timestamp: 1, tiltX: 30 })
  })

  it('rejects malformed strokes', () => {
    const cases: Record<string, unknown>[] = [
      { ...goodStroke(), id: '../../x' },
      { ...goodStroke(), tool: 'laser' },
      { ...goodStroke(), color: 'javascript:alert(1)' },
      { ...goodStroke(), pressureCurve: 'wobbly' },
      { ...goodStroke(), opacity: 2 },
      { ...goodStroke(), baseWidth: -1 },
      { ...goodStroke(), points: 'nope' },
    ]
    for (const c of cases) expect(() => asStrokes([c])).toThrow(ValidationError)
    expect(() => asStrokes('nope')).toThrow(ValidationError)
    expect(() => asStrokes([null])).toThrow(ValidationError)
  })
})

describe('asImages', () => {
  const allowAll = () => true

  it('treats a missing list as empty', () => {
    expect(asImages(undefined, allowAll)).toEqual([])
    expect(asImages(null, allowAll)).toEqual([])
  })

  it('returns a clean copy of valid images', () => {
    expect(asImages([{ ...goodImage(), junk: 1 }], allowAll)).toEqual([goodImage()])
  })

  it('rejects an image whose file is not allowed by the caller', () => {
    const seen: string[] = []
    const onlyData = (src: string) => { seen.push(src); return src.startsWith('/data/') }
    expect(() => asImages([{ ...goodImage(), src: '/etc/passwd' }], onlyData)).toThrow(/outside the data directory/)
    expect(seen).toEqual(['/etc/passwd'])
    expect(asImages([goodImage()], onlyData)).toHaveLength(1)
  })

  it('rejects malformed images', () => {
    expect(() => asImages([{ ...goodImage(), locked: 'no' }], allowAll)).toThrow(ValidationError)
    expect(() => asImages([{ ...goodImage(), width: NaN }], allowAll)).toThrow(ValidationError)
    expect(() => asImages([{ ...goodImage(), opacity: 3 }], allowAll)).toThrow(ValidationError)
    expect(() => asImages({}, allowAll)).toThrow(ValidationError)
  })
})

describe('asPageMetadata', () => {
  it('accepts a normal page and rejects absurd sizes', () => {
    expect(asPageMetadata({ template: 'lined', width: 2480, height: 3508, extra: 1 }))
      .toEqual({ template: 'lined', width: 2480, height: 3508 })
    expect(() => asPageMetadata({ template: 'lined', width: 0, height: 3508 })).toThrow(ValidationError)
    expect(() => asPageMetadata({ template: 'lined', width: 1e7, height: 3508 })).toThrow(ValidationError)
    expect(() => asPageMetadata({ template: 'nope', width: 10, height: 10 })).toThrow(ValidationError)
  })
})

describe('parseStrokeFile', () => {
  it('parses a well-formed file', () => {
    const file = { version: 1, strokes: [goodStroke()], images: [], metadata: { template: 'blank', width: 1, height: 1 } }
    expect(parseStrokeFile(JSON.stringify(file))).toEqual(file)
  })

  it('accepts files written before images existed', () => {
    expect(parseStrokeFile(JSON.stringify({ strokes: [] }))).toEqual({ strokes: [] })
  })

  it('returns null for truncated or wrongly shaped content', () => {
    const json = JSON.stringify({ strokes: [goodStroke()] })
    expect(parseStrokeFile(json.slice(0, json.length - 5))).toBeNull()
    expect(parseStrokeFile('')).toBeNull()
    expect(parseStrokeFile('null')).toBeNull()
    expect(parseStrokeFile('[]')).toBeNull()
    expect(parseStrokeFile('{"strokes": {}}')).toBeNull()
    expect(parseStrokeFile('{"strokes": [], "images": 3}')).toBeNull()
    expect(parseStrokeFile('{"strokes": [{"id": "a"}]}')).toBeNull()
    expect(parseStrokeFile('{"strokes": [null]}')).toBeNull()
  })
})
