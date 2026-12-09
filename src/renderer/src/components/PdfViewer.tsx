import { Crosshair, ExternalLink, MoonStar, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { api } from '../api'
import { loadPdf } from '../pdf/pdf'
import { PdfView } from '../pdf/PdfView'
import { forwardSync, inverseSync, updateSettings } from '../project'
import { useStore } from '../store'
import { samePath } from '../util/paths'

/** The compiled-output PDF pane (right of the editor). */
export function PdfViewer(): ReactNode {
  const pdfPath = useStore((s) => s.pdfPath)
  const pdfVersion = useStore((s) => s.pdfVersion)
  const width = useStore((s) => s.sizes.pdf)
  const dark = useStore((s) => s.settings.pdfDarkMode)
  const forward = useStore((s) => s.forward)
  const result = useStore((s) => s.lastResult)
  const compiling = useStore((s) => s.compiling)

  const isRecovered = !!result?.recovered && samePath(result.pdfPath, pdfPath)
  const failed = result?.status === 'failed' && !isRecovered

  const banner = (
    <>
      {isRecovered && (
        <div className="pdf-banner recovered">
          ⚠ Rendered with errors: {result!.recoveredRegions.length} broken block(s) shown as placeholders.
          <button className="btn small" style={{ marginLeft: 'auto' }} onClick={() => useStore.setState({ showBottom: true, bottomView: 'problems' })}>
            Show problems
          </button>
        </div>
      )}
      {failed && pdfPath && (
        <div className="pdf-banner failed">
          ✖ Last build failed: showing the previous PDF.
          <button className="btn small" style={{ marginLeft: 'auto' }} onClick={() => useStore.setState({ showBottom: true, bottomView: 'problems' })}>
            Show problems
          </button>
        </div>
      )}
    </>
  )

  return (
    <PdfView
      path={pdfPath}
      version={pdfVersion}
      remember
      dark={dark}
      load={loadPdf}
      marks={forward}
      style={{ width }}
      onInverse={(page, x, y) => void inverseSync(page, x, y)}
      onPage={(page, pages) => useStore.setState({ pdfPage: page, pdfPages: pages })}
      pageTitle="Ctrl+click or double-click: jump to source"
      banner={banner}
      empty={
        <div className="pdf-empty">
          <div>
            <div style={{ fontSize: 15, marginBottom: 6 }}>{compiling ? 'Building…' : 'No PDF yet'}</div>
            Compile with <b>F5</b> or <b>Ctrl+Enter</b>.
            <br />
            Double-click or Ctrl+click in the PDF jumps to the source.
          </div>
        </div>
      }
      toolbarRight={
        <>
          <button className="icon-btn small" title="Show cursor position in PDF (Ctrl+Alt+J)" aria-label="Show cursor position in PDF (Ctrl+Alt+J)" onClick={() => void forwardSync()}>
            <Crosshair size={15} />
          </button>
          <button className={`icon-btn small ${dark ? 'active' : ''}`} title="Dark pages" aria-label="Dark pages" onClick={() => void updateSettings({ pdfDarkMode: !dark })}>
            <MoonStar size={15} />
          </button>
          <button className="icon-btn small" title="Open in external viewer" aria-label="Open in external viewer" disabled={!pdfPath} onClick={() => pdfPath && void api.shell.openPath(pdfPath)}>
            <ExternalLink size={14} />
          </button>
          <button className="icon-btn small" title="Hide PDF viewer (Ctrl+Alt+P)" aria-label="Hide PDF viewer (Ctrl+Alt+P)" onClick={() => useStore.setState({ showPdf: false })}>
            <X size={14} />
          </button>
        </>
      }
    />
  )
}
