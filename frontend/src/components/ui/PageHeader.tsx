import type { ReactNode } from 'react'
import { InfoTip } from './InfoTip'

/** Page title with one action. Pass `back` as a plain Link; the title keeps its place with or without it. */
export function PageHeader({
  title,
  info,
  action,
  back,
}: {
  title: string
  info?: ReactNode
  action?: ReactNode
  back?: ReactNode
}) {
  return (
    <header className="page-header">
      {back && <div className="page-back">{back}</div>}
      <div className="page-title">
        <h1>{title}</h1>
        {info && <InfoTip label={`About ${title}`}>{info}</InfoTip>}
      </div>
      {action && <div className="page-action">{action}</div>}
    </header>
  )
}
