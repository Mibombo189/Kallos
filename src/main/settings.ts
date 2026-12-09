import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import { DEFAULT_SETTINGS, type Settings } from '@shared/types'

const dir = (): string => app.getPath('userData')
const settingsFile = (): string => join(dir(), 'settings.json')
const keyFile = (): string => join(dir(), 'anthropic.key')

let cache: Settings | null = null

export function loadSettings(): Settings {
  if (cache) return cache
  try {
    const raw = JSON.parse(readFileSync(settingsFile(), 'utf8'))
    cache = { ...DEFAULT_SETTINGS, ...raw }
  } catch {
    cache = { ...DEFAULT_SETTINGS }
  }
  return cache!
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...loadSettings(), ...patch }
  cache = next
  mkdirSync(dir(), { recursive: true })
  writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8')
  return next
}

const keysDir = (): string => join(dir(), 'keys')
const providerKeyFile = (provider: string): string => join(keysDir(), `${provider.replace(/[^\w-]/g, '_')}.key`)

/** API keys (one per AI provider) are encrypted with Windows DPAPI via Electron safeStorage. */
export function setApiKey(provider: string, key: string | null): void {
  mkdirSync(keysDir(), { recursive: true })
  const f = providerKeyFile(provider)
  if (!key) {
    if (existsSync(f)) unlinkSync(f)
    // The pre-0.2 single key file belonged to Anthropic.
    if (provider === 'anthropic' && existsSync(keyFile())) unlinkSync(keyFile())
    return
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS encryption is not available; refusing to store the API key in plain text.')
  }
  writeFileSync(f, safeStorage.encryptString(key.trim()))
}

const ENV_KEYS: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GEMINI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  qwen: 'DASHSCOPE_API_KEY',
  xai: 'XAI_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY'
}

export function getApiKey(provider: string): string | null {
  const env = ENV_KEYS[provider] && process.env[ENV_KEYS[provider]]
  if (env) return env
  for (const f of [providerKeyFile(provider), provider === 'anthropic' ? keyFile() : null]) {
    try {
      if (f && existsSync(f)) return safeStorage.decryptString(readFileSync(f))
    } catch {
      /* unreadable: treat as missing */
    }
  }
  return null
}

/**
 * Is a key stored? Checks for the file without decrypting it: keys are only
 * decrypted (Windows DPAPI) when a request is actually sent, not at every start
 * (frequent DPAPI decryption by an unknown app is a password-stealer signal).
 */
export function hasApiKey(provider: string): boolean {
  if (ENV_KEYS[provider] && process.env[ENV_KEYS[provider]]) return true
  return existsSync(providerKeyFile(provider)) || (provider === 'anthropic' && existsSync(keyFile()))
}
