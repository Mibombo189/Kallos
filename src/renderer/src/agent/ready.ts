import { aiConfig } from '@shared/types'
import { api } from '../api'
import { getState, useStore } from '../store'

/** Recompute whether the chosen AI provider can be used (key present, or none needed). */
export async function refreshAiReady(): Promise<void> {
  const { provider } = aiConfig(getState().settings)
  const ready = provider.needsKey ? await api.settings.hasKey(provider.id).catch(() => false) : true
  useStore.setState({ hasApiKey: ready })
}
