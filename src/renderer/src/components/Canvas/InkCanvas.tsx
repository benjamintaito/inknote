import { useRef, useEffect, useCallback, type RefObject } from 'react'
import { errorMessage } from '../../ipc'
import type { Viewport, PageImage } from '@shared/types'
import type { InkToolSettings } from '../../hooks/useInkCanvas'
import { useInkCanvas } from '../../hooks/useInkCanvas'
import { useImageInsertion } from '../../hooks/useImageInsertion'
import { useSpacePan } from '../../hooks/useSpacePan'
import { DEFAULT_TOOL_SETTINGS } from './toolDefaults'
import { TouchGestureHandler } from './TouchGestureHandler'
import { clampScale, fitToContainer, viewportTransform, zoomAtPoint } from './viewport'
import { useNotebookStore } from '../../stores/notebookStore'
import { exportAnnotatedPDF } from '../PDF/pdfExport'
import ImageSelectionOverlay from './ImageSelectionOverlay'

function generateThumbnail(canvas: HTMLCanvasElement): string {
  const W = 200
  const offscreen = document.createElement('canvas')
  offscreen.width  = W
  offscreen.height = Math.round(canvas.height * (W / canvas.width))
  const ctx = offscreen.getContext('2d')!
  ctx.drawImage(canvas, 0, 0, offscreen.width, offscreen.height)
  return offscreen.toDataURL('image/jpeg', 0.75)
}

// Non-PDF pages are A4 at 300 DPI
const PAGE_W = 2480
const PAGE_H = 3508

export interface InkCanvasProps {
  toolSettingsRef?: RefObject<InkToolSettings>
}

export default function InkCanvas({ toolSettingsRef }: InkCanvasProps) {
  const containerRef  = useRef<HTMLDivElement>(null)
  const backgroundRef = useRef<HTMLCanvasElement>(null)
  const overlayRef    = useRef<HTMLCanvasElement>(null)
  const viewportRef = useRef<Viewport>({ scale: 1, offsetX: 0, offsetY: 0 })
  const internalToolRef = useRef<InkToolSettings>(DEFAULT_TOOL_SETTINGS)
  const activeToolRef   = toolSettingsRef ?? internalToolRef

  const {
    undo, redo, clearCanvas, isDrawingRef, palm,
    loadPageData, addImageToPage, updateImageInPage, removeImageFromPage,
  } = useInkCanvas(
    containerRef,
    backgroundRef,
    overlayRef,
    viewportRef,
    activeToolRef
  )

  const prevPageRef     = useRef<{ id: string; notebookId: string; hadThumbnail: boolean } | null>(null)
  const loadedPageIdRef = useRef<string | null>(null)
  const pageTouchedRef  = useRef(false)   // current page was edited since it was loaded

  useEffect(() => {
    function handleState(state: ReturnType<typeof useNotebookStore.getState>) {
      const page = state.activePage
      if (state.isDirty) pageTouchedRef.current = true

      // Page switched: snapshot the outgoing page's canvas as its thumbnail
      // (only if it changed or never had one — flipping pages must not write files)
      if (page?.id !== prevPageRef.current?.id) {
        const prev = prevPageRef.current
        if (prev && backgroundRef.current && (pageTouchedRef.current || !prev.hadThumbnail)) {
          const thumbnail = generateThumbnail(backgroundRef.current)
          void useNotebookStore.getState().saveThumbnail(thumbnail, {
            notebookId: prev.notebookId,
            pageId:     prev.id,
          })
        }
        prevPageRef.current = page
          ? { id: page.id, notebookId: page.notebookId, hadThumbnail: page.thumbnailPath !== null }
          : null
        loadedPageIdRef.current = null
        pageTouchedRef.current = false
        // Blank the canvas right away so the outgoing page's content can't be
        // edited (or saved) as if it belonged to the incoming page
        loadPageData([], [], page?.template ?? 'blank')
      }

      // Load page content once the async stroke fetch has finished.
      // (selectPage sets activePage first with empty strokes, then fills them in.)
      if (!page || state.isLoading) return
      if (loadedPageIdRef.current === page.id) return
      loadedPageIdRef.current = page.id
      loadPageData(state.strokes, state.images, page.template ?? 'blank')
    }
    const unsub = useNotebookStore.subscribe(handleState)
    handleState(useNotebookStore.getState())
    return unsub
  }, [loadPageData, backgroundRef])

  const applyTransform = useCallback(() => {
    const vp = viewportRef.current
    const t = viewportTransform(vp)
    if (backgroundRef.current) backgroundRef.current.style.transform = t
    if (overlayRef.current)    overlayRef.current.style.transform    = t
    window.dispatchEvent(new CustomEvent('ink:zoom',     { detail: vp.scale }))
    window.dispatchEvent(new CustomEvent('ink:viewport', { detail: { ...vp } }))
  }, [])

  const zoomAt = useCallback(
    (screenX: number, screenY: number, factor: number) => {
      viewportRef.current = zoomAtPoint(viewportRef.current, screenX, screenY, factor)
      applyTransform()
    },
    [applyTransform]
  )

  useEffect(() => {
    const bg = backgroundRef.current
    const ov = overlayRef.current
    const container = containerRef.current
    if (!bg || !ov || !container) return
    bg.width = PAGE_W;  bg.height = PAGE_H
    ov.width = PAGE_W;  ov.height = PAGE_H
    const ctx = bg.getContext('2d')
    if (ctx) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, PAGE_W, PAGE_H) }
    const { width, height } = container.getBoundingClientRect()
    viewportRef.current = fitToContainer(width, height, PAGE_W, PAGE_H)
    applyTransform()
  }, [applyTransform])

  // ── Image insertion (toolbar button + clipboard paste) ────────────────────────

  useImageInsertion(containerRef, viewportRef, addImageToPage)

  // ── Wheel zoom/pan ────────────────────────────────────────────────────────────

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey) {
        const factor = e.deltaY < 0 ? 1.08 : 0.93
        // Viewport offsets are container-relative — convert from client coords
        const rect = container.getBoundingClientRect()
        zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor)
      } else {
        const vp = viewportRef.current
        viewportRef.current = { ...vp, offsetX: vp.offsetX - e.deltaX, offsetY: vp.offsetY - e.deltaY }
        applyTransform()
      }
    }
    container.addEventListener('wheel', onWheel, { passive: false })
    return () => container.removeEventListener('wheel', onWheel)
  }, [zoomAt, applyTransform])

  // ── Touch gesture handler ─────────────────────────────────────────────────────

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const handler = new TouchGestureHandler(container, {
      getViewport:       () => viewportRef.current,
      setViewport:       (vp) => { viewportRef.current = vp },
      onViewportChange:  applyTransform,
      clampScale,
      isPenActive:       () => palm.penDown || isDrawingRef.current !== null,
      shouldProcessTouch: (e) => palm.shouldProcess(e),
      inertiaDecay:      0.93,
      inertiaThreshold:  0.4,
    })
    return () => handler.dispose()
  }, [applyTransform, isDrawingRef, palm])

  // ── Space + drag pan ──────────────────────────────────────────────────────────

  useSpacePan(containerRef, viewportRef, applyTransform, 'none')

  // ── ink:action event handler ──────────────────────────────────────────────────

  useEffect(() => {
    const container = containerRef.current
    const handler = (e: Event) => {
      const action = (e as CustomEvent<string>).detail
      switch (action) {
        case 'undo':       undo(); break
        case 'redo':       redo(); break
        case 'clear':      clearCanvas(); break
        case 'zoom-in':
        case 'zoom-out': {
          if (!container) break
          const { width, height } = container.getBoundingClientRect()
          zoomAt(width / 2, height / 2, action === 'zoom-in' ? 1.2 : 1 / 1.2)
          break
        }
        case 'zoom-reset': {
          if (!container) break
          const { width, height } = container.getBoundingClientRect()
          viewportRef.current = fitToContainer(width, height, PAGE_W, PAGE_H)
          applyTransform()
          break
        }
        case 'export': {
          const { activeNotebook, pages } = useNotebookStore.getState()
          if (activeNotebook) void exportAnnotatedPDF(activeNotebook.id, activeNotebook.name, pages)
          break
        }
      }
    }
    window.addEventListener('ink:action', handler)
    return () => window.removeEventListener('ink:action', handler)
  }, [undo, redo, clearCanvas, zoomAt, applyTransform])

  // ── Duplicate image helper (passed to overlay context menu) ──────────────────

  const onAddDuplicateImage = useCallback((src: PageImage) => {
    // Re-add with a new ID, offset by 20px
    addImageToPage(src.src, src.x + src.width / 2 + 20, src.y + src.height / 2 + 20)
      .catch((e: unknown) => useNotebookStore.setState({ error: errorMessage(e) }))
  }, [addImageToPage])

  return (
    <div
      ref={containerRef}
      className="relative flex-1 overflow-hidden bg-surface-100 select-none"
      style={{ touchAction: 'none', cursor: 'none' }}
    >
      <canvas
        ref={backgroundRef}
        className="absolute top-0 left-0 origin-top-left shadow-xl"
        style={{ willChange: 'transform' }}
        aria-label="Ink canvas — confirmed strokes"
      />
      <canvas
        ref={overlayRef}
        className="absolute top-0 left-0 origin-top-left"
        style={{ willChange: 'transform', pointerEvents: 'all' }}
        aria-label="Ink canvas — active stroke"
      />
      <ImageSelectionOverlay
        viewportRef={viewportRef}
        containerRef={containerRef}
        onUpdateImage={updateImageInPage}
        onRemoveImage={removeImageFromPage}
        onAddDuplicateImage={onAddDuplicateImage}
      />
    </div>
  )
}
