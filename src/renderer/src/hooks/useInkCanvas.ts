import { useRef, useCallback, useEffect, useState, type RefObject } from 'react'
import type { Point, Stroke, PageImage, ToolType, PressureCurve, Viewport, PageTemplate } from '@shared/types'
import { IPC } from '@shared/types'
import { ipc } from '../ipc'
import { PenInputHandler } from '../components/Canvas/PenInputHandler'
import type { RawPoint } from '../components/Canvas/PenInputHandler'
import { PalmRejection } from '../components/Canvas/PalmRejection'
import { smoothPoints } from '../components/Canvas/StrokeSmoothing'
import { renderStroke } from '../components/Canvas/StrokeRenderer'
import { renderTemplate } from '../components/Notebook/PageTemplates'
import { hitTestStroke, splitStroke } from '../components/Canvas/eraser'
import { interpolateLine, snapAngle } from '../components/Canvas/lineTool'
import { screenToCanvas } from '../components/Canvas/viewport'
import { predictNextPoints } from '../components/Canvas/PredictiveInk'
import { UndoHistory } from './undoHistory'
import type { ImageUpdateOptions } from './undoHistory'
import { useNotebookStore } from '../stores/notebookStore'
import { useToolStore } from '../stores/toolStore'

// ── Tool settings ──────────────────────────────────────────────────────────────

export interface InkToolSettings {
  tool: ToolType
  color: string
  baseWidth: number
  pressureCurve: PressureCurve
  opacity: number
}

const DEFAULT_TOOL: InkToolSettings = {
  tool: 'pen',
  color: '#1a1a2e',
  baseWidth: 3,
  pressureCurve: 'smooth',
  opacity: 1,
}

const newId = () => crypto.randomUUID()

// ── Image rendering helper ─────────────────────────────────────────────────────

function drawImagesOnCtx(
  ctx: CanvasRenderingContext2D,
  images: PageImage[],
  cache: Map<string, HTMLImageElement>,
  template: string
): void {
  if (images.length === 0) return
  const sorted = [...images].sort((a, b) => a.zIndex - b.zIndex)
  for (const img of sorted) {
    const el = cache.get(img.id)
    if (!el || !el.complete || el.naturalWidth === 0) continue
    ctx.save()
    ctx.globalAlpha = img.opacity
    if (template === 'pdf') {
      // On PDF pages keep images fully opaque for readability
      ctx.globalCompositeOperation = 'source-over'
    }
    ctx.translate(img.x + img.width / 2, img.y + img.height / 2)
    ctx.rotate((img.rotation * Math.PI) / 180)
    ctx.drawImage(el, -img.width / 2, -img.height / 2, img.width, img.height)
    ctx.restore()
  }
}

// ── Bitmap cache constants ─────────────────────────────────────────────────────

const BITMAP_FREEZE_THRESHOLD = 1000
const BITMAP_FREEZE_TAIL = 50

// ── Cursor indicator helper ────────────────────────────────────────────────────

function drawCursorIndicator(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tool: InkToolSettings
): void {
  const radius = Math.max(2, tool.baseWidth / 2)
  ctx.save()
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)

  if (tool.tool === 'eraser') {
    ctx.globalAlpha = 1
    ctx.strokeStyle = '#9ca3af'
    ctx.lineWidth = 1.5
    ctx.stroke()
  } else {
    ctx.globalAlpha = tool.tool === 'highlighter' ? 0.35 : 0.65
    ctx.fillStyle = tool.color
    ctx.fill()
  }
  ctx.restore()
}

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * useInkCanvas — the ink pipeline for one page.
 *
 *   pointer events → PenInputHandler (+ PalmRejection) → page coordinates
 *     → live stroke on the overlay canvas (smoothed + predicted, one rAF per frame)
 *     → on pen-up: smoothed stroke appended to the history and drawn on the
 *       background canvas, then handed to the notebook store for auto-save.
 *
 * Two canvases share the same transform: `background` holds everything
 * committed (template, images, strokes) and `overlay` only the stroke in
 * progress, so drawing never repaints the page.
 */
export function useInkCanvas(
  containerRef: RefObject<HTMLElement>,
  backgroundRef: RefObject<HTMLCanvasElement>,
  overlayRef: RefObject<HTMLCanvasElement>,
  viewportRef: RefObject<Viewport>,
  toolRef: RefObject<InkToolSettings>
) {
  // One instance per mounted canvas (state initialisers run once)
  const [history] = useState(() => new UndoHistory())
  const [palm] = useState(() => new PalmRejection({ penCooldownMs: 500, maxTouchSize: 80 }))

  const currentStroke = useRef<Stroke | null>(null)
  const rafId = useRef<number | null>(null)
  const handlerRef = useRef<PenInputHandler | null>(null)
  const currentTemplateRef = useRef<PageTemplate>('blank')

  // What the background canvas currently shows: the exact stroke list of the
  // last full or incremental draw, or null when the canvas must be repainted
  // from scratch (images changed, page loaded, canvas resized).
  const drawnRef = useRef<Stroke[] | null>(null)

  // Bitmap cache: frozenCanvasRef holds template + images + the first
  // frozenCountRef strokes (exactly the ones in frozenStrokesRef)
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const frozenCountRef = useRef<number>(0)
  const frozenStrokesRef = useRef<Stroke[]>([])

  // Predictive ink
  const predictedPointsRef = useRef<Point[]>([])

  // Cursor indicator position (in canvas coords)
  const cursorPosRef = useRef<{ x: number; y: number } | null>(null)

  // Eraser gesture session: the stroke list when the gesture started
  const eraserSessionRef = useRef<{ before: Stroke[]; radius: number } | null>(null)

  // Straight-line mode
  const lineStartRef = useRef<{ x: number; y: number; pressure: number; timestamp: number } | null>(null)
  const shiftHeldRef = useRef<boolean>(false)

  // Loaded HTMLImageElement objects keyed by PageImage.id (kept for the whole
  // page session so undoing a deletion can show the image again)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())
  // Bumped on every page load; async image loads from an older page are ignored
  const pageSeqRef = useRef(0)

  // ── Canvas utilities ─────────────────────────────────────────────────────────

  const getBackgroundCtx = useCallback(() => backgroundRef.current?.getContext('2d') ?? null, [backgroundRef])
  const getOverlayCtx    = useCallback(() => overlayRef.current?.getContext('2d') ?? null, [overlayRef])

  const clearOverlay = useCallback(() => {
    const ctx = getOverlayCtx()
    if (ctx) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  }, [getOverlayCtx])

  // ── Coordinate transform ──────────────────────────────────────────────────────

  const toCanvasCoords = useCallback(
    (rawX: number, rawY: number): [number, number] => {
      const vp = viewportRef.current
      if (!vp) return [rawX, rawY]
      return screenToCanvas(vp, rawX, rawY)
    },
    [viewportRef]
  )

  // ── Bitmap freeze ─────────────────────────────────────────────────────────────

  const invalidateFrozen = useCallback(() => {
    frozenCanvasRef.current = null
    frozenCountRef.current  = 0
    frozenStrokesRef.current = []
  }, [])

  /** The cache is only usable if `strokes` still starts with the frozen strokes
   *  (erasing or undoing inside the frozen range changes that prefix). */
  const isFrozenValid = useCallback((strokes: Stroke[]): boolean => {
    if (!frozenCanvasRef.current) return false
    const frozen = frozenStrokesRef.current
    if (strokes.length < frozen.length) return false
    for (let i = 0; i < frozen.length; i++) {
      if (strokes[i] !== frozen[i]) return false
    }
    return true
  }, [])

  const tryFreezeBitmap = useCallback((strokes: Stroke[]) => {
    if (strokes.length <= BITMAP_FREEZE_TAIL) return
    // Only rebuild once enough unfrozen strokes have accumulated; rebuilding
    // on every stroke would cost more than not caching at all.
    if (isFrozenValid(strokes) && strokes.length - frozenCountRef.current < BITMAP_FREEZE_TAIL * 2) return
    const freezeUpTo = strokes.length - BITMAP_FREEZE_TAIL
    const bg = backgroundRef.current
    if (!bg) return
    const frozenCanvas = document.createElement('canvas')
    frozenCanvas.width = bg.width
    frozenCanvas.height = bg.height
    const frozenCtx = frozenCanvas.getContext('2d')
    if (!frozenCtx) return
    // Frozen bitmap includes template + images (images are static during a stroke session)
    const template = currentTemplateRef.current
    renderTemplate(frozenCtx, template, bg.width, bg.height)
    drawImagesOnCtx(frozenCtx, history.images, imageCacheRef.current, template)
    const pdfMode = template === 'pdf'
    const frozen = strokes.slice(0, freezeUpTo)
    for (const s of frozen) renderStroke(frozenCtx, s, 0, pdfMode)
    frozenCanvasRef.current = frozenCanvas
    frozenCountRef.current = freezeUpTo
    frozenStrokesRef.current = frozen
  }, [backgroundRef, history, isFrozenValid])

  // ── Background drawing ────────────────────────────────────────────────────────

  /**
   * Make the background canvas show template + images + `strokes`.
   *
   * When `strokes` is the list already on the canvas plus one new stroke (the
   * normal case: the pen was just lifted), only that stroke is drawn on top.
   * Anything else (undo, erase, images, page load) repaints the page, starting
   * from the frozen bitmap when it is still valid.
   */
  const drawBackground = useCallback((strokes: Stroke[]) => {
    const ctx = getBackgroundCtx()
    if (!ctx) return

    const pdfMode = currentTemplateRef.current === 'pdf'
    const drawn = drawnRef.current

    if (drawn && strokes.length === drawn.length + 1 && drawn.every((s, i) => s === strokes[i])) {
      renderStroke(ctx, strokes[strokes.length - 1], 0, pdfMode)
      drawnRef.current = strokes
      return
    }

    // Invalidate cache if a frozen stroke was erased / undone / reordered
    if (frozenCanvasRef.current && !isFrozenValid(strokes)) invalidateFrozen()

    const template = currentTemplateRef.current
    if (frozenCanvasRef.current) {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      ctx.drawImage(frozenCanvasRef.current, 0, 0)
      for (let i = frozenCountRef.current; i < strokes.length; i++) renderStroke(ctx, strokes[i], 0, pdfMode)
    } else {
      renderTemplate(ctx, template, ctx.canvas.width, ctx.canvas.height)
      drawImagesOnCtx(ctx, history.images, imageCacheRef.current, template)
      for (const s of strokes) renderStroke(ctx, s, 0, pdfMode)
    }
    drawnRef.current = strokes
  }, [getBackgroundCtx, history, invalidateFrozen, isFrozenValid])

  /** Repaint everything; use after anything other than the stroke list changed. */
  const repaint = useCallback(() => {
    invalidateFrozen()
    drawnRef.current = null
    drawBackground(history.strokes)
  }, [drawBackground, history, invalidateFrozen])

  /** Redraw after the stroke list changed and hand the new list to the store (marks the page dirty). */
  const strokesChanged = useCallback(() => {
    drawBackground(history.strokes)
    useNotebookStore.getState().setStrokes(history.strokes)
  }, [drawBackground, history])

  // ── Image element loader ──────────────────────────────────────────────────────

  const loadImageElement = useCallback(async (img: PageImage): Promise<void> => {
    if (imageCacheRef.current.has(img.id)) return
    const seq = pageSeqRef.current
    try {
      const dataUrl = await ipc(IPC.IMAGE_READ, { filePath: img.src })
      if (!dataUrl) return
      const el = new Image()
      el.onload = () => {
        // Page switched while loading — this image belongs to another page
        if (seq !== pageSeqRef.current) return
        imageCacheRef.current.set(img.id, el)
        // Pure re-render: the page data didn't change, don't mark it dirty
        repaint()
      }
      el.src = dataUrl
    } catch {
      // Image file missing or unreadable — the page still works without it
    }
  }, [repaint])

  /** Redraw after the image list changed and hand the new list to the store. */
  const imagesChanged = useCallback(() => {
    useNotebookStore.getState().setImages(history.images)
    // Undoing a deletion can bring back an image that is not decoded yet
    for (const img of history.images) void loadImageElement(img)
    repaint()
  }, [history, loadImageElement, repaint])

  // ── Load page data (called on page switch from InkCanvas) ─────────────────────

  const loadPageData = useCallback(
    (strokes: Stroke[], images: PageImage[], template: PageTemplate) => {
      pageSeqRef.current++
      currentTemplateRef.current = template

      // Drop any gesture that was in progress on the previous page
      currentStroke.current = null
      eraserSessionRef.current = null
      lineStartRef.current = null
      predictedPointsRef.current = []

      history.reset(strokes, images)
      imageCacheRef.current.clear()

      // Initial render (images are decoded asynchronously and painted when ready)
      repaint()
      clearOverlay()
      for (const img of images) void loadImageElement(img)
    },
    [history, repaint, clearOverlay, loadImageElement]
  )

  // ── Image page operations (called from InkCanvas) ─────────────────────────────

  /**
   * Insert an image already saved to disk, centred on (centerX, centerY) in
   * page coordinates (default: the middle of the page).
   */
  const addImageToPage = useCallback(
    async (filePath: string, centerX?: number, centerY?: number): Promise<void> => {
      const seq = pageSeqRef.current
      // Read through IPC: the renderer has no direct file access
      const dataUrl = await ipc(IPC.IMAGE_READ, { filePath })
      if (!dataUrl) throw new Error('No se pudo leer la imagen.')

      const el = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('No se pudo decodificar la imagen.'))
        image.src = dataUrl
      })
      // The page changed while the image was loading: don't add it to the new one
      if (seq !== pageSeqRef.current) return

      const bg = backgroundRef.current
      const ow = el.naturalWidth
      const oh = el.naturalHeight
      if (ow === 0 || oh === 0) throw new Error('La imagen está vacía.')
      // Default size: at most a third of the page width, preserving aspect ratio
      const maxW = bg ? Math.max(100, bg.width / 3) : 800
      const w = Math.min(ow, maxW)
      const h = Math.round(oh * (w / ow))
      const cx = centerX ?? (bg ? bg.width / 2 : 0)
      const cy = centerY ?? (bg ? bg.height / 2 : 0)
      const img: PageImage = {
        id:             newId(),
        src:            filePath,
        x:              cx - w / 2,
        y:              cy - h / 2,
        width:          w,
        height:         h,
        originalWidth:  ow,
        originalHeight: oh,
        rotation:       0,
        opacity:        1,
        locked:         false,
        zIndex:         history.images.reduce((max, i) => Math.max(max, i.zIndex), -1) + 1,
      }
      imageCacheRef.current.set(img.id, el)
      history.addImage(img)
      imagesChanged()
    },
    [backgroundRef, history, imagesChanged]
  )

  /** Update image properties (position, size, rotation, etc.) with undo support. */
  const updateImageInPage = useCallback(
    (id: string, after: Partial<PageImage>, opts?: ImageUpdateOptions) => {
      if (history.updateImage(id, after, opts)) imagesChanged()
    },
    [history, imagesChanged]
  )

  /** Remove an image by id with undo support. */
  const removeImageFromPage = useCallback(
    (id: string) => {
      if (history.removeImage(id)) imagesChanged()
    },
    [history, imagesChanged]
  )

  // ── RAF render loop (overlay only) ───────────────────────────────────────────

  const renderOverlay = useCallback(() => {
    rafId.current = null
    const ctx = getOverlayCtx()
    if (!ctx) return
    const stroke = currentStroke.current
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)

    if (stroke && stroke.points.length >= 1) {
      // Draw the real stroke
      renderStroke(ctx, { ...stroke, points: smoothPoints(stroke.points) })

      // Predicted continuation: fainter, attached to the tip of the real stroke
      const predicted = predictedPointsRef.current
      if (predicted.length > 0) {
        const tip = stroke.points[stroke.points.length - 1]
        renderStroke(ctx, { ...stroke, opacity: stroke.opacity * 0.35, points: [tip, ...predicted] })
      }
    } else {
      // Draw cursor indicator when not actively drawing (not in select/pan mode)
      const cursorPos = cursorPosRef.current
      const activeTool = useToolStore.getState().activeTool
      if (cursorPos && activeTool !== 'select' && activeTool !== 'pan') {
        const tool = toolRef.current ?? DEFAULT_TOOL
        drawCursorIndicator(ctx, cursorPos.x, cursorPos.y, tool)
      }
    }
  }, [getOverlayCtx, toolRef])

  const scheduleRender = useCallback(() => {
    if (rafId.current !== null) return
    rafId.current = requestAnimationFrame(renderOverlay)
  }, [renderOverlay])

  // ── Eraser logic ──────────────────────────────────────────────────────────────

  const applyErase = useCallback(
    (cx: number, cy: number, radius: number) => {
      const { eraserMode } = useToolStore.getState()
      const strokes = history.strokes

      if (eraserMode === 'stroke') {
        // Remove every stroke the eraser circle touches
        const next = strokes.filter((s) => !hitTestStroke(s, cx, cy, radius))
        if (next.length === strokes.length) return
        history.previewStrokes(next)
      } else {
        // Area eraser: split strokes at the erased circle
        let changed = false
        const next: Stroke[] = []
        for (const s of strokes) {
          if (!hitTestStroke(s, cx, cy, radius)) { next.push(s); continue }
          const parts = splitStroke(s, cx, cy, radius, newId)
          if (parts.length !== 1 || parts[0] !== s) changed = true
          next.push(...parts)
        }
        if (!changed) return
        history.previewStrokes(next)
      }
      drawBackground(history.strokes)
    },
    [history, drawBackground]
  )

  const handleEraserStart = useCallback(
    (raw: RawPoint, radius: number) => {
      eraserSessionRef.current = { before: history.strokes, radius }
      const [cx, cy] = toCanvasCoords(raw.x, raw.y)
      applyErase(cx, cy, radius)
      cursorPosRef.current = { x: cx, y: cy }
      scheduleRender()
    },
    [toCanvasCoords, applyErase, history, scheduleRender]
  )

  const handleEraserMove = useCallback(
    (raw: RawPoint) => {
      const session = eraserSessionRef.current
      if (!session) return
      const [cx, cy] = toCanvasCoords(raw.x, raw.y)
      applyErase(cx, cy, session.radius)
      cursorPosRef.current = { x: cx, y: cy }
      scheduleRender()
    },
    [toCanvasCoords, applyErase, scheduleRender]
  )

  const handleEraserEnd = useCallback(() => {
    const session = eraserSessionRef.current
    eraserSessionRef.current = null
    if (!session) return
    // One undo step for the whole gesture; sync the store so auto-save picks it up
    if (history.commitStrokes(session.before)) {
      useNotebookStore.getState().setStrokes(history.strokes)
    }
    scheduleRender()
  }, [history, scheduleRender])

  // ── Stroke lifecycle ─────────────────────────────────────────────────────────

  const handleStrokeStart = useCallback(
    (raw: RawPoint) => {
      // Nothing to draw on: no page selected, or its strokes are still loading.
      // Ink drawn now could not be saved and would be wiped when the page arrives.
      const { activePage, isLoading } = useNotebookStore.getState()
      if (!activePage || isLoading) return

      // Select and pan modes must not create strokes. toolRef only carries
      // drawing settings, so check the actual active tool in the store.
      const toolState = useToolStore.getState()
      if (toolState.activeTool === 'select' || toolState.activeTool === 'pan') return

      const tool = toolRef.current ?? DEFAULT_TOOL
      if (tool.tool === 'eraser') { handleEraserStart(raw, tool.baseWidth / 2); return }
      // The stylus eraser (tail button / inverted pen) erases whatever tool is selected
      if (raw.eraser) { handleEraserStart(raw, toolState.eraserWidth / 2); return }

      const [cx, cy] = toCanvasCoords(raw.x, raw.y)
      const straightLine = toolState.straightLine

      // Straight-line mode: remember the start; moves replace the preview line
      lineStartRef.current = straightLine
        ? { x: cx, y: cy, pressure: raw.pressure, timestamp: raw.timestamp }
        : null

      predictedPointsRef.current = []
      currentStroke.current = {
        id: newId(),
        points: [{
          x: cx, y: cy, pressure: raw.pressure,
          tiltX: straightLine ? 0 : raw.tiltX,
          tiltY: straightLine ? 0 : raw.tiltY,
          timestamp: raw.timestamp,
        }],
        tool: tool.tool, color: tool.color, baseWidth: tool.baseWidth,
        pressureCurve: tool.pressureCurve, opacity: tool.opacity,
        timestamp: raw.timestamp,
      }
      scheduleRender()
    },
    [toCanvasCoords, toolRef, scheduleRender, handleEraserStart]
  )

  /** End point of the straight line being drawn (snapped to 45° while Shift is held). */
  const lineTo = useCallback(
    (start: { x: number; y: number; pressure: number; timestamp: number }, raw: RawPoint): Point[] => {
      const [rawX, rawY] = toCanvasCoords(raw.x, raw.y)
      const [x, y] = shiftHeldRef.current ? snapAngle(start.x, start.y, rawX, rawY) : [rawX, rawY]
      return interpolateLine(start, { x, y, pressure: raw.pressure, timestamp: raw.timestamp })
    },
    [toCanvasCoords]
  )

  const handleStrokeMove = useCallback(
    (raw: RawPoint) => {
      if (eraserSessionRef.current) { handleEraserMove(raw); return }

      const stroke = currentStroke.current
      if (!stroke) return

      // Straight-line mode: replace preview with interpolated line
      if (lineStartRef.current) {
        currentStroke.current = { ...stroke, points: lineTo(lineStartRef.current, raw) }
        scheduleRender()
        return
      }

      const [cx, cy] = toCanvasCoords(raw.x, raw.y)
      stroke.points.push({ x: cx, y: cy, pressure: raw.pressure, tiltX: raw.tiltX, tiltY: raw.tiltY, timestamp: raw.timestamp })
      predictedPointsRef.current = predictNextPoints(stroke.points)
      scheduleRender()
    },
    [toCanvasCoords, scheduleRender, handleEraserMove, lineTo]
  )

  const handleStrokeEnd = useCallback(
    (raw: RawPoint) => {
      if (eraserSessionRef.current) { handleEraserEnd(); return }

      const stroke = currentStroke.current
      if (!stroke) return
      const lineStart = lineStartRef.current
      currentStroke.current = null
      lineStartRef.current = null
      predictedPointsRef.current = []
      if (rafId.current !== null) { cancelAnimationFrame(rafId.current); rafId.current = null }
      clearOverlay()

      const points = lineStart ? lineTo(lineStart, raw) : smoothPoints(stroke.points)
      if (points.length >= 1) {
        history.addStroke({ ...stroke, points })
        strokesChanged()
        if (history.strokes.length > BITMAP_FREEZE_THRESHOLD) tryFreezeBitmap(history.strokes)
      }
      scheduleRender()
    },
    [clearOverlay, history, strokesChanged, tryFreezeBitmap, scheduleRender, handleEraserEnd, lineTo]
  )

  // ── Undo / redo / clear ───────────────────────────────────────────────────────

  const applyHistoryStep = useCallback((step: 'undo' | 'redo') => {
    // Changing the stroke list under a stroke or erase gesture in progress
    // would corrupt the step being recorded
    if (currentStroke.current || eraserSessionRef.current) return
    const change = step === 'undo' ? history.undo() : history.redo()
    if (change === 'strokes') strokesChanged()
    else if (change === 'images') imagesChanged()
  }, [history, strokesChanged, imagesChanged])

  const undo = useCallback(() => applyHistoryStep('undo'), [applyHistoryStep])
  const redo = useCallback(() => applyHistoryStep('redo'), [applyHistoryStep])

  /** Remove all ink from the page (images stay). Undoable. */
  const clearCanvas = useCallback(() => {
    if (currentStroke.current || eraserSessionRef.current) return
    clearOverlay()
    if (history.clearStrokes()) strokesChanged()
  }, [clearOverlay, history, strokesChanged])

  // ── Pointer move/leave for cursor indicator ───────────────────────────────────

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const onPointerMove = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect()
      const [cx, cy] = toCanvasCoords(e.clientX - rect.left, e.clientY - rect.top)
      cursorPosRef.current = { x: cx, y: cy }
      if (!currentStroke.current) scheduleRender()
    }

    const onPointerLeave = () => {
      cursorPosRef.current = null
      if (!currentStroke.current) scheduleRender()
    }

    el.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerleave', onPointerLeave)
    return () => {
      el.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerleave', onPointerLeave)
    }
  }, [containerRef, toCanvasCoords, scheduleRender])

  // ── Input handler ─────────────────────────────────────────────────────────────

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    handlerRef.current?.dispose()
    handlerRef.current = new PenInputHandler(
      el,
      { onStrokeStart: handleStrokeStart, onStrokeMove: handleStrokeMove, onStrokeEnd: handleStrokeEnd },
      palm
    )
    return () => { handlerRef.current?.dispose(); handlerRef.current = null }
  }, [containerRef, palm, handleStrokeStart, handleStrokeMove, handleStrokeEnd])

  // ── Shift key tracking for straight-line angle snap ───────────────────────────
  // (App-wide keyboard shortcuts live in useKeyboardShortcuts — this hook only
  //  tracks Shift for the straight-line angle snap.)

  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftHeldRef.current = true }
    const up   = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftHeldRef.current = false }
    const blur = () => { shiftHeldRef.current = false }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup',   up)
    window.addEventListener('blur',    blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup',   up)
      window.removeEventListener('blur',    blur)
    }
  }, [])

  // ── Cleanup ───────────────────────────────────────────────────────────────────

  useEffect(() => () => {
    if (rafId.current !== null) cancelAnimationFrame(rafId.current)
    rafId.current = null
  }, [])

  // ── Public API ────────────────────────────────────────────────────────────────

  return {
    isDrawingRef: currentStroke,
    /** Palm filter shared with the touch gesture handler. */
    palm,
    toCanvasCoords,
    loadPageData,
    addImageToPage,
    updateImageInPage,
    removeImageFromPage,
    undo,
    redo,
    clearCanvas,
  }
}
