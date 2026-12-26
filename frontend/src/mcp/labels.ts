/** Turns a stored value such as `create_document` into readable text. */
export function readable(value: string) {
  const words = value.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
