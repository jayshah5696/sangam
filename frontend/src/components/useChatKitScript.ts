import { useCallback, useEffect, useState } from 'react'

export const CHATKIT_SCRIPT_SRC = 'https://cdn.platform.openai.com/deployments/chatkit/chatkit.js'

export type ChatKitScriptStatus = 'loading' | 'ready' | 'error'

const SCRIPT_LOAD_TIMEOUT_MS = 20_000

const chatKitDefined = () => Boolean(customElements.get('openai-chatkit'))

/**
 * The page's ChatKit script tag. A tag remembers its outcome in `data-state`, because its
 * events never repeat: a tag that failed is replaced instead of awaited.
 */
function chatKitScript() {
  const existing = window.document.querySelector<HTMLScriptElement>(`script[src="${CHATKIT_SCRIPT_SRC}"]`)
  if (existing && existing.dataset.state !== 'error') return existing
  existing?.remove()
  const script = window.document.createElement('script')
  script.src = CHATKIT_SCRIPT_SRC
  script.async = true
  script.dataset.state = 'loading'
  script.addEventListener('load', () => (script.dataset.state = 'ready'))
  script.addEventListener('error', () => (script.dataset.state = 'error'))
  window.document.head.append(script)
  return script
}

export function useChatKitScript(enabled: boolean) {
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<ChatKitScriptStatus>(chatKitDefined() ? 'ready' : 'loading')

  useEffect(() => {
    if (!enabled || chatKitDefined()) return
    const script = chatKitScript()
    let active = true
    const timeout = window.setTimeout(() => {
      setStatus((current) => (current === 'loading' ? 'error' : current))
    }, SCRIPT_LOAD_TIMEOUT_MS)
    const settle = (next: ChatKitScriptStatus) => {
      if (!active) return
      clearTimeout(timeout)
      setStatus(next)
    }
    const loaded = () => settle('ready')
    const failed = () => settle('error')
    script.addEventListener('load', loaded)
    script.addEventListener('error', failed)
    void customElements.whenDefined('openai-chatkit').then(loaded)
    return () => {
      active = false
      clearTimeout(timeout)
      script.removeEventListener('load', loaded)
      script.removeEventListener('error', failed)
    }
  }, [attempt, enabled])

  const retry = useCallback(() => {
    window.document.querySelector(`script[src="${CHATKIT_SCRIPT_SRC}"]`)?.remove()
    setStatus(chatKitDefined() ? 'ready' : 'loading')
    setAttempt((value) => value + 1)
  }, [])

  return { status: chatKitDefined() ? 'ready' : status, retry } as const
}
