import type { Stroke, PageImage } from '@shared/types'

// ── Action types ───────────────────────────────────────────────────────────────

type AddStroke      = { type: 'add';            stroke: Stroke }
/** Any other change to the stroke list (erase, clear): full before/after lists. */
type ReplaceStrokes = { type: 'replace';        before: Stroke[]; after: Stroke[] }
type ImageAdd       = { type: 'image-add';      image: PageImage }
type ImageRemove    = { type: 'image-remove';   image: PageImage; index: number }
type ImageUpdate    = { type: 'image-update';   id: string; before: Partial<PageImage>; after: Partial<PageImage> }

type UndoAction = AddStroke | ReplaceStrokes | ImageAdd | ImageRemove | ImageUpdate

/** What an undo/redo step changed, so the caller knows what to redraw. */
export type HistoryChange = 'strokes' | 'images' | null

export const MAX_HISTORY = 50

export interface ImageUpdateOptions {
  /** false = apply without recording an undo step (live drag preview). Default true. */
  record?: boolean
  /** Explicit "before" state, e.g. the image at drag start when committing a drag. */
  before?: Partial<PageImage>
}

/**
 * UndoHistory — the strokes and images of the page being edited, plus a
 * linear undo/redo history over them.
 *
 * The stroke and image arrays are treated as immutable: every change installs
 * a new array, so callers can compare references to detect changes.
 *
 * Erasing and clearing are stored as before/after snapshots of the stroke
 * list (arrays of references, not copies of the strokes). Undo then restores
 * the exact previous list, including the stacking order, which a
 * "removed/added" diff cannot do.
 */
export class UndoHistory {
  private _strokes: Stroke[] = []
  private _images: PageImage[] = []
  private undoStack: UndoAction[] = []
  private redoStack: UndoAction[] = []

  get strokes(): Stroke[] { return this._strokes }
  get images(): PageImage[] { return this._images }
  get canUndo(): boolean { return this.undoStack.length > 0 }
  get canRedo(): boolean { return this.redoStack.length > 0 }

  private push(action: UndoAction): void {
    this.undoStack.push(action)
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift()
    this.redoStack = []
  }

  /** Load a page: replaces all content and forgets the history. */
  reset(strokes: Stroke[], images: PageImage[]): void {
    this._strokes = strokes
    this._images = images
    this.undoStack = []
    this.redoStack = []
  }

  // ── Strokes ──────────────────────────────────────────────────────────────────

  addStroke(stroke: Stroke): void {
    this._strokes = [...this._strokes, stroke]
    this.push({ type: 'add', stroke })
  }

  /**
   * Replace the stroke list without recording a step. Used while an eraser
   * gesture is in progress; finish the gesture with commitStrokes().
   */
  previewStrokes(next: Stroke[]): void {
    this._strokes = next
  }

  /**
   * Record the change from `before` to the current stroke list as one undo
   * step. Returns false (and records nothing) if the list did not change.
   */
  commitStrokes(before: Stroke[]): boolean {
    const after = this._strokes
    if (before === after) return false
    if (before.length === after.length && before.every((s, i) => s === after[i])) return false
    this.push({ type: 'replace', before, after })
    return true
  }

  /** Remove every stroke as one undoable step. Images are kept. */
  clearStrokes(): boolean {
    const before = this._strokes
    if (before.length === 0) return false
    this._strokes = []
    this.push({ type: 'replace', before, after: this._strokes })
    return true
  }

  // ── Images ───────────────────────────────────────────────────────────────────

  addImage(image: PageImage): void {
    this._images = [...this._images, image]
    this.push({ type: 'image-add', image })
  }

  removeImage(id: string): boolean {
    const index = this._images.findIndex((i) => i.id === id)
    if (index === -1) return false
    const image = this._images[index]
    this._images = this._images.filter((i) => i.id !== id)
    this.push({ type: 'image-remove', image, index })
    return true
  }

  updateImage(id: string, after: Partial<PageImage>, opts: ImageUpdateOptions = {}): boolean {
    const existing = this._images.find((i) => i.id === id)
    if (!existing) return false
    const before: Partial<PageImage> = { ...opts.before }
    for (const key of Object.keys(after) as (keyof PageImage)[]) {
      if (!(key in before)) Object.assign(before, { [key]: existing[key] })
    }
    this._images = this._images.map((i) => (i.id === id ? { ...i, ...after } : i))
    if (opts.record !== false) this.push({ type: 'image-update', id, before, after })
    return true
  }

  // ── Undo / redo ──────────────────────────────────────────────────────────────

  // Each stack holds actions as originally performed: undo reverts the action
  // and moves it to the redo stack, redo re-applies it and moves it back.

  undo(): HistoryChange {
    const action = this.undoStack.pop()
    if (!action) return null
    this.redoStack.push(action)
    switch (action.type) {
      case 'add':
        this._strokes = this._strokes.filter((s) => s.id !== action.stroke.id)
        return 'strokes'
      case 'replace':
        this._strokes = action.before
        return 'strokes'
      case 'image-add':
        this._images = this._images.filter((i) => i.id !== action.image.id)
        return 'images'
      case 'image-remove': {
        const next = [...this._images]
        next.splice(Math.min(action.index, next.length), 0, action.image)
        this._images = next
        return 'images'
      }
      case 'image-update':
        this._images = this._images.map((i) => (i.id === action.id ? { ...i, ...action.before } : i))
        return 'images'
    }
  }

  redo(): HistoryChange {
    const action = this.redoStack.pop()
    if (!action) return null
    this.undoStack.push(action)
    switch (action.type) {
      case 'add':
        this._strokes = [...this._strokes, action.stroke]
        return 'strokes'
      case 'replace':
        this._strokes = action.after
        return 'strokes'
      case 'image-add':
        this._images = [...this._images, action.image]
        return 'images'
      case 'image-remove':
        this._images = this._images.filter((i) => i.id !== action.image.id)
        return 'images'
      case 'image-update':
        this._images = this._images.map((i) => (i.id === action.id ? { ...i, ...action.after } : i))
        return 'images'
    }
  }
}
