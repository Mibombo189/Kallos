import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Monaco's TypeScript/CSS/HTML/JSON services (and their 15 MB of workers) are left out: Kallos edits LaTeX.
// Those files still open as text; JS, CSS and HTML keep their colours from Monaco's basic tokenizers.
const noMonacoServices = {
  name: 'kallos:no-monaco-services',
  enforce: 'pre' as const,
  load: (id: string) => (/monaco-editor[\\/]esm[\\/]vs[\\/]languages[\\/]features[\\/](typescript|css|html|json)[\\/]register\.js$/.test(id) ? 'export {}' : null)
}

// Monaco 0.58 bundles its own DOMPurify 3.4.17 (CVE-2026-140391, CVE-2026-144292). Load the project's
// patched dompurify instead, so the app ships one up-to-date copy. package.json "overrides" makes
// Monaco's own dompurify dependency that same package, so this import cannot fall back to 3.4.17.
const monacoUsesOurDompurify = {
  name: 'kallos:monaco-dompurify',
  enforce: 'pre' as const,
  load: (id: string) => (/monaco-editor[\\/]esm[\\/]vs[\\/]base[\\/]browser[\\/]dompurify[\\/]dompurify\.js$/.test(id) ? "export { default } from 'dompurify'" : null)
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
    plugins: [react(), noMonacoServices, monacoUsesOurDompurify],
    worker: { format: 'es' },
    build: { chunkSizeWarningLimit: 8000 }
  }
})
