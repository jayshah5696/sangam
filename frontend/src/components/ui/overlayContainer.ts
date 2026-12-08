export function overlayContainer(anchor: Element): Element {
  const dialog = anchor.closest('dialog[open]')
  if (dialog) return dialog
  const root = anchor.getRootNode()
  return root instanceof ShadowRoot ? overlayContainer(root.host) : anchor.ownerDocument.body
}
