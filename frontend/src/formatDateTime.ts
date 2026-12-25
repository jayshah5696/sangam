/** Format a timestamp the same way everywhere: a readable date and time without seconds. */
export function formatDateTime(value: string | number | Date) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
