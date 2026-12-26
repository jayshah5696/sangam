import type { ReactNode } from 'react'
import { InfoTip } from './InfoTip'

/** Titled group of settings. `id` is the target settings search scrolls to and focuses. */
export function SettingsSection({
  id,
  title,
  info,
  action,
  children,
}: {
  id: string
  title: string
  info?: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="settings-group" id={id} tabIndex={-1} aria-labelledby={`${id}-title`}>
      <header>
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          {info && <InfoTip label={`About ${title}`}>{info}</InfoTip>}
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}
