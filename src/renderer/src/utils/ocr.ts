/**
 * ocr.ts — Tesseract.js wrapper for on-device handwriting recognition.
 *
 * Everything runs locally: the Tesseract worker script, its WebAssembly core
 * and the Spanish/English language data are copied into the renderer bundle at
 * build time (see `ocrAssets` in electron.vite.config.ts) and loaded from
 * there. Nothing is downloaded and no page content leaves the machine.
 *
 * Design:
 * - One worker, created on first use and reused; it is shut down after a few
 *   minutes without OCR so it does not hold its memory for the whole session
 * - Strokes are rendered to a high-contrast black-on-white bitmap first
 * - Recognition runs in the worker, off the UI thread
 */

import { createWorker, type Worker } from 'tesseract.js'
import type { Stroke } from '@shared/types'
import { renderAllStrokes } from '../components/Canvas/StrokeRenderer'

// ── Worker singleton ────────────────────────────────────────────────────────────

const OCR_LANGUAGES = ['spa', 'eng']
const IDLE_SHUTDOWN_MS = 3 * 60 * 1000

let _workerPromise: Promise<Worker> | null = null
let _progressCb: ((p: OCRProgress) => void) | null = null
let _idleTimer: ReturnType<typeof setTimeout> | null = null
let _unloadHooked = false

/** URL of a file under `ocr/` in the renderer bundle (http in dev, file:// when packaged). */
const assetUrl = (path: string) => new URL(`ocr/${path}`, document.baseURI).href

function getWorker(): Promise<Worker> {
  if (_idleTimer !== null) { clearTimeout(_idleTimer); _idleTimer = null }
  if (!_unloadHooked) {
    // Registered here (not in main.tsx) so this module stays lazily loaded
    _unloadHooked = true
    window.addEventListener('beforeunload', () => { void terminateOCRWorker() })
  }
  if (!_workerPromise) {
    _workerPromise = createWorker(OCR_LANGUAGES, 1, {
      workerPath:    assetUrl('worker.min.js'),
      corePath:      assetUrl('core'),
      langPath:      assetUrl('lang'),
      // Load the worker straight from its URL: the default wraps it in a blob
      // that importScripts() a CDN copy, which the CSP rightly refuses
      workerBlobURL: false,
      // The language data ships with the app; no need to copy it to IndexedDB
      cacheMethod:   'none',
      logger: (m: { status: string; progress: number }) => {
        if (m.status === 'recognizing text') {
          _progressCb?.({
            status: 'Reconociendo texto…',
            progress: 0.15 + m.progress * 0.85,
          })
        }
      },
    }).catch((err) => {
      _workerPromise = null // Allow retry on next call
      throw err instanceof Error ? err : new Error(String(err))
    })
  }
  return _workerPromise
}

function scheduleIdleShutdown(): void {
  if (_idleTimer !== null) clearTimeout(_idleTimer)
  _idleTimer = setTimeout(() => {
    _idleTimer = null
    void terminateOCRWorker()
  }, IDLE_SHUTDOWN_MS)
}

// ── Image pre-processing ────────────────────────────────────────────────────────

/** Render strokes to a full-res canvas (white bg + ink strokes), then downscale. */
function renderStrokesToCanvas(
  strokes: Stroke[],
  width: number,
  height: number
): HTMLCanvasElement {
  // Render at full page resolution using the existing StrokeRenderer.
  // The page size can be smaller than the canvas the strokes were drawn on
  // (PDF pages store points but are annotated at PDF_RENDER_SCALE), so grow
  // the canvas to fit every stroke.
  for (const s of strokes) {
    for (const p of s.points) {
      if (p.x + s.baseWidth > width)  width  = Math.ceil(p.x + s.baseWidth)
      if (p.y + s.baseWidth > height) height = Math.ceil(p.y + s.baseWidth)
    }
  }
  const full = document.createElement('canvas')
  full.width  = width
  full.height = height
  const ctx = full.getContext('2d')!
  // 'blank' template → white background, then all strokes in their colors
  renderAllStrokes(ctx, strokes, 'blank')

  // Downscale to ~half for faster OCR (still well above Tesseract's 300 DPI recommendation)
  const scale  = 0.5
  const small  = document.createElement('canvas')
  small.width  = Math.round(width  * scale)
  small.height = Math.round(height * scale)
  const sCtx   = small.getContext('2d', { willReadFrequently: true })!
  sCtx.drawImage(full, 0, 0, small.width, small.height)
  return small
}

/**
 * Binarize canvas: any pixel that is "not white" becomes pure black.
 * This normalises all ink colors (even faint highlighter) to solid black,
 * which dramatically improves Tesseract recognition accuracy.
 */
function binarize(canvas: HTMLCanvasElement): void {
  const ctx  = canvas.getContext('2d', { willReadFrequently: true })!
  const img  = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const data = img.data
  for (let i = 0; i < data.length; i += 4) {
    // Transparent pixels (e.g. cut out by legacy eraser strokes) count as paper
    const isWhite = data[i + 3] < 128 ||
      (data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240)
    const val = isWhite ? 255 : 0
    data[i]     = val
    data[i + 1] = val
    data[i + 2] = val
    data[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

// ── Public API ──────────────────────────────────────────────────────────────────

export interface OCRProgress {
  status: string
  progress: number // 0–1
}

/**
 * Recognise handwritten text in the given strokes.
 *
 * @param strokes    Stroke data for the page
 * @param width      Page width in canvas units
 * @param height     Page height in canvas units
 * @param onProgress Optional progress callback (0–1)
 * @returns          Recognised text (may be empty)
 */
export async function recognizeText(
  strokes: Stroke[],
  width: number,
  height: number,
  onProgress?: (p: OCRProgress) => void
): Promise<string> {
  // Highlighter marks cover text rather than form it; binarized they become
  // solid black blobs that wreck recognition
  const inkStrokes = strokes.filter((s) => s.tool !== 'eraser' && s.tool !== 'highlighter')
  if (inkStrokes.length === 0) return ''

  onProgress?.({ status: 'Preparando imagen…', progress: 0 })
  const canvas = renderStrokesToCanvas(
    strokes.filter((s) => s.tool !== 'highlighter'), width, height
  )
  binarize(canvas)

  onProgress?.({ status: 'Cargando motor OCR…', progress: 0.1 })
  _progressCb = onProgress ?? null

  try {
    const worker = await getWorker()
    const { data } = await worker.recognize(canvas)
    return data.text.trim()
  } finally {
    _progressCb = null
    scheduleIdleShutdown()
  }
}

/** Shut the worker down and free its memory. The next recognizeText() starts a new one. */
export async function terminateOCRWorker(): Promise<void> {
  if (_idleTimer !== null) { clearTimeout(_idleTimer); _idleTimer = null }
  const pending = _workerPromise
  if (!pending) return
  _workerPromise = null
  const worker = await pending.catch(() => null)
  await worker?.terminate()
}
