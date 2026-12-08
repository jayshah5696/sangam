/** Older Safari reports the composition-confirming key as 229 after compositionend. */
export function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}
