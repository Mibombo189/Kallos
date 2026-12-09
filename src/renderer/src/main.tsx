import { createRoot } from 'react-dom/client'
import './styles.css'
import { setupMonaco } from './editor/monaco'
import { App } from './App'
import * as project from './project'
import { getState, useStore } from './store'
import { suggestAt } from './editor/completion'
import { useAgent } from './agent/agentStore'
import { lastSent, newChat, sendToAgent } from './agent/loop'
import { completeIn, proseRules } from './editor/completion'
import { proseWords } from './editor/prose'
import { dollarAction } from './editor/dollar'
import * as collab from './collab/session'
import { getEditor } from './components/Editor'
import { runTool, TOOL_DEFS } from './agent/tools'

// Send uncaught UI errors to the persistent log (%APPDATA%\Kallos\logs\texide.log).
window.addEventListener('error', (e) => void window.api?.app.log('error', `window.onerror: ${e.message}`, `${e.filename}:${e.lineno}`))
window.addEventListener('unhandledrejection', (e) =>
  void window.api?.app.log('error', `unhandledrejection: ${String((e.reason as Error)?.stack ?? e.reason)}`)
)

setupMonaco()
createRoot(document.getElementById('root')!).render(<App />)

// Automation/debug handle (used by the e2e checks over the DevTools protocol).
;(window as unknown as Record<string, unknown>).__texide = { project, getState, useStore, suggestAt, useAgent, getEditor, runTool, TOOL_DEFS, sendToAgent, newChat, lastSent: () => lastSent, collab, completeIn, dollarAction, proseWords, proseRules }
