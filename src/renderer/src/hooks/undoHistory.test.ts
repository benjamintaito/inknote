import { describe, expect, it } from 'vitest'
import type { PageImage } from '@shared/types'
import { MAX_HISTORY, UndoHistory } from './undoHistory'
import { pt, stroke } from '../test-helpers'

const s = (id: string) => stroke([pt(0, 0), pt(1, 1)], { id })
const ids = (h: UndoHistory) => h.strokes.map((x) => x.id)

function image(id: string, overrides: Partial<PageImage> = {}): PageImage {
  return {
    id, src: `/data/${id}.png`, x: 0, y: 0, width: 100, height: 50,
    originalWidth: 100, originalHeight: 50, rotation: 0, opacity: 1, locked: false, zIndex: 0,
    ...overrides,
  }
}

describe('UndoHistory: strokes', () => {
  it('undoes and redoes added strokes in order', () => {
    const h = new UndoHistory()
    h.addStroke(s('a'))
    h.addStroke(s('b'))
    expect(h.undo()).toBe('strokes')
    expect(ids(h)).toEqual(['a'])
    expect(h.undo()).toBe('strokes')
    expect(ids(h)).toEqual([])
    expect(h.undo()).toBeNull()
    expect(h.redo()).toBe('strokes')
    expect(h.redo()).toBe('strokes')
    expect(ids(h)).toEqual(['a', 'b'])
    expect(h.redo()).toBeNull()
  })

  it('a new action discards the redo stack', () => {
    const h = new UndoHistory()
    h.addStroke(s('a'))
    h.undo()
    h.addStroke(s('b'))
    expect(h.canRedo).toBe(false)
    expect(ids(h)).toEqual(['b'])
  })

  it('undoing an erase restores the strokes at their original stacking position', () => {
    // Regression: undo used to append erased strokes at the end, so a stroke
    // that was underneath came back on top.
    const h = new UndoHistory()
    h.reset([s('bottom'), s('middle'), s('top')], [])
    const before = h.strokes
    h.previewStrokes(h.strokes.filter((x) => x.id !== 'bottom'))
    expect(h.commitStrokes(before)).toBe(true)
    expect(ids(h)).toEqual(['middle', 'top'])
    h.undo()
    expect(ids(h)).toEqual(['bottom', 'middle', 'top'])
    h.redo()
    expect(ids(h)).toEqual(['middle', 'top'])
  })

  it('records a whole eraser gesture as a single step', () => {
    const h = new UndoHistory()
    h.reset([s('a'), s('b'), s('c')], [])
    const before = h.strokes
    h.previewStrokes([s('a1'), s('b'), s('c')])       // first move splits a
    h.previewStrokes([s('a1'), s('c')])               // second move removes b
    h.commitStrokes(before)
    h.undo()
    expect(ids(h)).toEqual(['a', 'b', 'c'])
    expect(h.canUndo).toBe(false)
  })

  it('does not record an eraser gesture that touched nothing', () => {
    const h = new UndoHistory()
    h.reset([s('a')], [])
    const before = h.strokes
    expect(h.commitStrokes(before)).toBe(false)
    h.previewStrokes([...before])
    expect(h.commitStrokes(before)).toBe(false)
    expect(h.canUndo).toBe(false)
  })

  it('clear is undoable and keeps images', () => {
    const h = new UndoHistory()
    h.reset([s('a'), s('b')], [image('i1')])
    expect(h.clearStrokes()).toBe(true)
    expect(h.strokes).toEqual([])
    expect(h.images).toHaveLength(1)
    h.undo()
    expect(ids(h)).toEqual(['a', 'b'])
    expect(h.clearStrokes()).toBe(true)
    expect(new UndoHistory().clearStrokes()).toBe(false)
  })

  it('mixes add and erase steps correctly', () => {
    const h = new UndoHistory()
    h.addStroke(s('a'))
    h.addStroke(s('b'))
    const before = h.strokes
    h.previewStrokes([before[1]])
    h.commitStrokes(before)
    h.addStroke(s('c'))
    expect(ids(h)).toEqual(['b', 'c'])
    h.undo(); expect(ids(h)).toEqual(['b'])
    h.undo(); expect(ids(h)).toEqual(['a', 'b'])
    h.undo(); expect(ids(h)).toEqual(['a'])
    h.redo(); h.redo(); h.redo()
    expect(ids(h)).toEqual(['b', 'c'])
  })

  it('installs a new array on every change', () => {
    const h = new UndoHistory()
    const a = h.strokes
    h.addStroke(s('a'))
    const b = h.strokes
    expect(b).not.toBe(a)
    h.undo()
    expect(h.strokes).not.toBe(b)
  })

  it('keeps at most MAX_HISTORY steps', () => {
    const h = new UndoHistory()
    for (let i = 0; i < MAX_HISTORY + 10; i++) h.addStroke(s(`s${i}`))
    let undone = 0
    while (h.undo()) undone++
    expect(undone).toBe(MAX_HISTORY)
    expect(h.strokes).toHaveLength(10)
  })

  it('reset forgets the history', () => {
    const h = new UndoHistory()
    h.addStroke(s('a'))
    h.reset([s('x')], [])
    expect(h.canUndo).toBe(false)
    expect(h.undo()).toBeNull()
    expect(ids(h)).toEqual(['x'])
  })
})

describe('UndoHistory: images', () => {
  it('undoes and redoes adding an image', () => {
    const h = new UndoHistory()
    h.addImage(image('i1'))
    expect(h.undo()).toBe('images')
    expect(h.images).toEqual([])
    expect(h.redo()).toBe('images')
    expect(h.images.map((i) => i.id)).toEqual(['i1'])
  })

  it('restores a removed image at its original index', () => {
    const h = new UndoHistory()
    h.reset([], [image('a'), image('b'), image('c')])
    expect(h.removeImage('b')).toBe(true)
    expect(h.removeImage('missing')).toBe(false)
    h.undo()
    expect(h.images.map((i) => i.id)).toEqual(['a', 'b', 'c'])
    h.redo()
    expect(h.images.map((i) => i.id)).toEqual(['a', 'c'])
  })

  it('undoes an update back to the previous values only for the changed fields', () => {
    const h = new UndoHistory()
    h.reset([], [image('a', { x: 10, y: 20, opacity: 0.5 })])
    h.updateImage('a', { x: 300 })
    expect(h.images[0]).toMatchObject({ x: 300, y: 20, opacity: 0.5 })
    h.undo()
    expect(h.images[0]).toMatchObject({ x: 10, y: 20, opacity: 0.5 })
    h.redo()
    expect(h.images[0].x).toBe(300)
  })

  it('a drag is one step: unrecorded previews, then a commit with the start state', () => {
    const h = new UndoHistory()
    h.reset([], [image('a', { x: 0, y: 0 })])
    h.updateImage('a', { x: 5, y: 5 }, { record: false })
    h.updateImage('a', { x: 40, y: 30 }, { record: false })
    expect(h.canUndo).toBe(false)
    h.updateImage('a', { x: 80, y: 60 }, { before: { x: 0, y: 0 } })
    expect(h.images[0]).toMatchObject({ x: 80, y: 60 })
    h.undo()
    expect(h.images[0]).toMatchObject({ x: 0, y: 0 })
    expect(h.canUndo).toBe(false)
  })

  it('ignores updates to unknown images', () => {
    const h = new UndoHistory()
    expect(h.updateImage('nope', { x: 1 })).toBe(false)
    expect(h.canUndo).toBe(false)
  })

  it('interleaves stroke and image steps', () => {
    const h = new UndoHistory()
    h.addStroke(s('a'))
    h.addImage(image('i1'))
    h.addStroke(s('b'))
    expect(h.undo()).toBe('strokes')
    expect(h.undo()).toBe('images')
    expect(h.undo()).toBe('strokes')
    expect(h.strokes).toEqual([])
    expect(h.images).toEqual([])
  })
})
