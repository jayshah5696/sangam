import type { ReactNode } from 'react'
import { InfoTip } from './InfoTip'

/** One setting per line. Pass `htmlFor` to label a native control and `id` when settings search links here. */
export function SettingRow({
  label,
  info,
  children,
  error,
  htmlFor,
  id,
}: {
  label: string
  info?: ReactNode
  children: ReactNode
  error?: string
  htmlFor?: string
  id?: string
}) {
  return (
    <div className="ui-setting-row" id={id} tabIndex={id ? -1 : undefined}>
      <div className="ui-setting-row-line">
        <div className="ui-setting-row-label">
          {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
          {info && <InfoTip label={`About ${label}`}>{info}</InfoTip>}
        </div>
        <div className="ui-setting-row-control">{children}</div>
      </div>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
