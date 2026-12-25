import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { api, type Document, type TrustedPreviewGrant } from '../api'
import { attachAppBridge } from '../appBridge'
import { StateMessage } from './ui/StateMessage'
import { queryKeys } from '../queryKeys'

/**
 * Shows one HTML revision in the isolated preview shell. The shell gets its token by message, once per
 * frame: later load events can come from document scripts, which must never receive it. Each grant has
 * its own frame, so a new grant is always delivered. An open preview does not ask for another grant,
 * because replacing the frame discards what the reader did in the document.
 */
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
    staleTime: 'static',
    gcTime: 0,
  })
  const activeGrant = suppliedGrant ?? grant.data
  const frameKey = activeGrant && `${appSlug ?? ''}:${revisionId}:${activeGrant.url}:${activeGrant.token}`
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const grantedFrameRef = useRef<HTMLIFrameElement | null>(null)
  const sendGrantOnce = (frame: HTMLIFrameElement) => {
    if (!activeGrant || grantedFrameRef.current === frame) return
    grantedFrameRef.current = frame
    frame.contentWindow?.postMessage({ type: 'sangam.preview/grant', token: activeGrant.token }, '*')
  }
  useEffect(() => {
    if (!appSlug || !frameKey || !iframeRef.current) return undefined
    return attachAppBridge({
      iframe: iframeRef.current,
      slug: appSlug,
      publicationToken,
    })
  }, [frameKey, appSlug, publicationToken])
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
      key={frameKey}
      ref={iframeRef}
      className="html-preview trusted"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src={activeGrant.url}
      onLoad={(event) => sendGrantOnce(event.currentTarget)}
    />
  )
}
