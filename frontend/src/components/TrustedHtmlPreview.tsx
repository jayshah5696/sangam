import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { api, type Document, type TrustedPreviewGrant } from '../api'
import { attachAppBridge } from '../appBridge'
import { StateMessage } from './ui/StateMessage'
import { queryKeys } from '../queryKeys'

export function TrustedHtmlPreview({
  document,
  revisionId,
  grant: suppliedGrant,
  title = 'Interactive HTML preview',
  appSlug,
  publicationToken,
}: {
  document?: Document
  revisionId: string
  grant?: TrustedPreviewGrant
  title?: string
  appSlug?: string
  publicationToken?: string
}) {
  const grant = useQuery({
    queryKey: queryKeys.trustedPreview.grant(
      document?.document_id ?? 'publication',
      revisionId,
      document?.trust_version ?? suppliedGrant?.token,
    ),
    queryFn: () => api.issueTrustedPreview(document!, revisionId),
    enabled: !suppliedGrant && Boolean(document),
    staleTime: 30_000,
  })
  const activeGrant = suppliedGrant ?? grant.data
  const hasGrant = Boolean(activeGrant)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    if (!appSlug || !hasGrant || !iframeRef.current) return undefined
    return attachAppBridge({
      iframe: iframeRef.current,
      slug: appSlug,
      publicationToken,
    })
  }, [hasGrant, appSlug, revisionId, publicationToken])
  if (!suppliedGrant && grant.isLoading) {
    return <StateMessage kind="loading" title="Preparing isolated HTML preview" />
  }
  if (!activeGrant) {
    return (
      <StateMessage
        kind="error"
        title="Interactive HTML preview could not be opened"
        description="Check the workspace JavaScript policy and isolated preview host configuration."
      />
    )
  }
  return (
    <iframe
      key={`${appSlug ?? ''}:${revisionId}`}
      ref={iframeRef}
      className="html-preview trusted"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src={`${activeGrant.url}#token=${encodeURIComponent(activeGrant.token)}`}
    />
  )
}
