import { useEffect, type RefObject } from 'react'
import type { Viewport } from '@shared/types'
import { IPC } from '@shared/types'
import { ipc, errorMessage } from '../ipc'
import { screenToCanvas } from '../components/Canvas/viewport'
import { useNotebookStore } from '../stores/notebookStore'

const CLIPBOARD_EXT: Record<string, string> = {
  'image/png':  'png',
  'image/jpeg': 'jpg',
  'image/gif':  'gif',
  'image/webp': 'webp',
  'image/bmp':  'bmp',
}

function reportError(e: unknown) {
  const msg = errorMessage(e)
  useNotebookStore.setState({ error: `No se pudo insertar la imagen: ${msg}` })
}

/**
 * Image insertion shared by the blank-page canvas and the PDF annotator:
 *  - the toolbar's "insert image" button (window event `ink:import-image`)
 *  - pasting an image from the clipboard
 *
 * The file is first copied into the notebook's assets by the main process,
 * then placed at the centre of the visible part of the page.
 */
export function useImageInsertion(
  containerRef: RefObject<HTMLElement>,
  viewportRef: RefObject<Viewport>,
  addImageToPage: (filePath: string, centerX?: number, centerY?: number) => Promise<void>
): void {
  useEffect(() => {
    /** Centre of the visible area, in page coordinates. */
    const viewCenter = (): [number | undefined, number | undefined] => {
      const container = containerRef.current
      const vp = viewportRef.current
      if (!container || !vp) return [undefined, undefined]
      return screenToCanvas(vp, container.clientWidth / 2, container.clientHeight / 2)
    }

    /** The page to insert into, or null when there is nothing to draw on. */
    const target = () => {
      const { activeNotebook, activePage, isLoading } = useNotebookStore.getState()
      return activeNotebook && activePage && !isLoading ? activeNotebook : null
    }

    const onImport = async () => {
      const notebook = target()
      if (!notebook) return
      try {
        const result = await ipc(IPC.IMAGE_IMPORT, { notebookId: notebook.id })
        if (result?.filePath) await addImageToPage(result.filePath, ...viewCenter())
      } catch (e) {
        reportError(e)
      }
    }

    const onPaste = async (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type in CLIPBOARD_EXT)
      const blob = item?.getAsFile()
      if (!item || !blob) return
      const notebook = target()
      if (!notebook) return
      e.preventDefault()
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        const result = await ipc(IPC.IMAGE_PASTE, { notebookId: notebook.id, bytes, ext: CLIPBOARD_EXT[item.type] })
        await addImageToPage(result.filePath, ...viewCenter())
      } catch (err) {
        reportError(err)
      }
    }

    const importListener = () => { void onImport() }
    const pasteListener = (e: ClipboardEvent) => { void onPaste(e) }
    window.addEventListener('ink:import-image', importListener)
    document.addEventListener('paste', pasteListener)
    return () => {
      window.removeEventListener('ink:import-image', importListener)
      document.removeEventListener('paste', pasteListener)
    }
  }, [addImageToPage, containerRef, viewportRef])
}
