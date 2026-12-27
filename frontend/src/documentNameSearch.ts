import { api } from './api'

const TYPING_PAUSE_MS = 100

export async function findDocumentsAfterPause(name: string, limit: number, signal: AbortSignal) {
  if (name) await new Promise((resolve) => setTimeout(resolve, TYPING_PAUSE_MS))
  signal.throwIfAborted()
  return api.findDocumentsByName(name, limit, signal)
}
