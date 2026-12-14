import { useEffect, type RefObject } from 'react'
import type { Viewport } from '@shared/types'

/**
 * Hold Space and drag (pen or mouse) to pan the page.
 *
 * The pointer listeners run in the capture phase and stop propagation, so the
 * drag never reaches the ink input handler and no stroke is drawn.
 *
 * @param idleCursor cursor to restore on the container when Space is released
 */
export function useSpacePan(
  containerRef: RefObject<HTMLElement>,
  viewportRef: RefObject<Viewport>,
  applyTransform: () => void,
  idleCursor: string
): void {
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let spaceDown = false
    let drag: { startX: number; startY: number; startOffX: number; startOffY: number } | null = null

    const release = () => {
      spaceDown = false
      drag = null
      container.style.cursor = idleCursor
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return
      if (e.code !== 'Space') return
      // Keep Space from "clicking" whichever toolbar button has focus
      e.preventDefault()
      if (e.repeat) return
      spaceDown = true
      container.style.cursor = 'grab'
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') release()
    }

    const onPointerDown = (e: PointerEvent) => {
      if (!spaceDown || e.pointerType === 'touch') return
      e.stopImmediatePropagation()
      const vp = viewportRef.current
      if (!vp) return
      drag = { startX: e.clientX, startY: e.clientY, startOffX: vp.offsetX, startOffY: vp.offsetY }
      try { container.setPointerCapture(e.pointerId) } catch { /* pointer already gone */ }
      container.style.cursor = 'grabbing'
    }

    const onPointerMove = (e: PointerEvent) => {
      const vp = viewportRef.current
      if (!drag || !vp) return
      e.stopImmediatePropagation()
      // Mutated in place: the viewport ref object is owned by the canvas component
      vp.offsetX = drag.startOffX + (e.clientX - drag.startX)
      vp.offsetY = drag.startOffY + (e.clientY - drag.startY)
      applyTransform()
    }

    const onPointerUp = (e: PointerEvent) => {
      if (!drag) return
      e.stopImmediatePropagation()
      drag = null
      container.style.cursor = spaceDown ? 'grab' : idleCursor
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    container.addEventListener('pointerdown',   onPointerDown, { capture: true })
    container.addEventListener('pointermove',   onPointerMove, { capture: true })
    container.addEventListener('pointerup',     onPointerUp,   { capture: true })
    container.addEventListener('pointercancel', onPointerUp,   { capture: true })

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
      container.removeEventListener('pointerdown',   onPointerDown, { capture: true })
      container.removeEventListener('pointermove',   onPointerMove, { capture: true })
      container.removeEventListener('pointerup',     onPointerUp,   { capture: true })
      container.removeEventListener('pointercancel', onPointerUp,   { capture: true })
    }
  }, [containerRef, viewportRef, applyTransform, idleCursor])
}
