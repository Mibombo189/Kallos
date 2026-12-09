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
    plugins: [react(), noMonacoServices],
    worker: { format: 'es' },
    build: { chunkSizeWarningLimit: 8000 }
  }
})
