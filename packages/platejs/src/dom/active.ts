/** The element with the focus, also inside of open shadow roots. */
export function getActiveElement(
  root: DocumentOrShadowRoot = document
): Element | null {
  let active = root.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}
