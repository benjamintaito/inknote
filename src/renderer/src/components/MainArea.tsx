import { type RefObject } from 'react'
import InkCanvas from './Canvas/InkCanvas'
import PDFAnnotator from './PDF/PDFAnnotator'
import ErrorBoundary from './ErrorBoundary'
import OcrPanel from './OcrPanel'
import type { InkToolSettings } from '../hooks/useInkCanvas'
import { useNotebookStore } from '../stores/notebookStore'

interface MainAreaProps {
  toolRef?: RefObject<InkToolSettings>
}

export default function MainArea({ toolRef }: MainAreaProps) {
  const activePage = useNotebookStore((s) => s.activePage)
  const isLoading  = useNotebookStore((s) => s.isLoading)
  const isPDFPage = activePage?.pdfPath != null

  return (
    <main className="relative flex flex-1 overflow-hidden">
      <ErrorBoundary message="Error al renderizar el lienzo">
        {isPDFPage
          ? <PDFAnnotator toolSettingsRef={toolRef} />
          : <InkCanvas toolSettingsRef={toolRef} />
        }
      </ErrorBoundary>
      {/* Without a page there is nothing to save ink to, and the canvas ignores input */}
      {!activePage && !isLoading && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface-100/80 pointer-events-none">
          <p className="px-4 py-2 rounded-lg bg-white/90 shadow text-sm text-ink-soft">
            Crea o selecciona un cuaderno para empezar a escribir
          </p>
        </div>
      )}
      <OcrPanel />
    </main>
  )
}
