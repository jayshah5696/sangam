import { useEffect, useState, type ReactNode } from 'react'

const confirmationMs = 2000

/** Copies `value`. The visible content can stay short, so `label` names what is copied. */
export function CopyButton({
  value,
  label,
  className = 'copy-button',
  children = 'Copy',
  copied = 'Copied',
}: {
  value: string
  label: string
  className?: string
  children?: ReactNode
  copied?: ReactNode
}) {
  const [result, setResult] = useState<{ value: string; ok: boolean } | null>(null)
  const current = result?.value === value ? result : null
  useEffect(() => {
    if (!result?.ok) return
    const timer = setTimeout(() => setResult(null), confirmationMs)
    return () => clearTimeout(timer)
  }, [result])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setResult({ value, ok: true })
    } catch {
      setResult({ value, ok: false })
    }
  }
  return (
    <>
      <button
        type="button"
        className={className}
        title={label}
        aria-label={label}
        onClick={() => void copy()}
      >
        {current?.ok ? copied : children}
      </button>
      {current?.ok && (
        <span className="visually-hidden" role="status">
          Copied
        </span>
      )}
      {current && !current.ok && (
        <span className="error-text" role="alert">
          Could not copy
        </span>
      )}
    </>
  )
}
