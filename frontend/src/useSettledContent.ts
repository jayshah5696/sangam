import { useEffect, useState } from 'react'

const LARGE_CONTENT_LENGTH = 20_000
const SETTLE_DELAY = 150

/**
 * Follow text that is expensive to render. Short text passes straight through;
 * long text updates when typing pauses, so rendering it never delays a keystroke.
 */
export function useSettledContent(content: string): string {
  const [settled, setSettled] = useState(content)
  const immediate = content.length < LARGE_CONTENT_LENGTH
  useEffect(() => {
    const timer = setTimeout(() => setSettled(content), immediate ? 0 : SETTLE_DELAY)
    return () => clearTimeout(timer)
  }, [content, immediate])
  return immediate ? content : settled
}
