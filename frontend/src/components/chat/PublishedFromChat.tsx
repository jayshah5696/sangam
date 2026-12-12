import type { IssuedPublication } from '../../api'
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
        title="Publication approved · copy this link now"
        description="The access token is shown only in your browser and is not returned to the assistant."
        value={`${href}#token=${result.token}`}
        copyLabel="Copy publication link"
        dismissLabel="I saved it"
        onDismiss={onDismiss}
      />
    )
  }
  return (
    <CompletionRow
      label="Publication created"
      detail={result.access_policy}
      openLabel="Open publication"
      href={href}
      onDismiss={onDismiss}
    />
  )
}
