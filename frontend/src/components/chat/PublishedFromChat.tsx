import type { IssuedPublication } from '../../api'
import { accessLabel } from '../../chatEffectCopy'
import { OneTimeSecret } from '../OneTimeSecret'
import { CompletionRow } from './CompletionRow'

export function PublishedFromChat({
  result,
  onDismiss,
}: {
  result: IssuedPublication
  onDismiss: () => void
}) {
  const href = result.url
  if (result.token) {
    return (
      <OneTimeSecret
        compact
        title="Published. Copy this link now."
        description="This link is shown once."
        value={`${href}#token=${result.token}`}
        copyLabel="Copy link"
        dismissLabel="I saved it"
        onDismiss={onDismiss}
      />
    )
  }
  return (
    <CompletionRow
      label="Published"
      detail={accessLabel[result.access_policy]}
      openLabel="Open page"
      href={href}
      onDismiss={onDismiss}
    />
  )
}
