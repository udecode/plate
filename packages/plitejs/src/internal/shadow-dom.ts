export const FOREIGN_CONTENTEDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])';

/**
 * Retrieves the deepest active element in the DOM, considering nested shadow DOMs.
 */
export const getActiveElement = (root?: Document | Node | null) => {
  const rootNode = root?.getRootNode?.() ?? null;
  let activeElement: Element | null =
    rootNode &&
    rootNode.nodeType === 11 &&
    'activeElement' in rootNode &&
    (rootNode as ShadowRoot).activeElement
      ? (rootNode as ShadowRoot).activeElement
      : null;

  if (!activeElement) {
    const ownerDocument =
      root == null
        ? typeof document === 'undefined'
          ? null
          : document
        : root.nodeType === 9
          ? (root as Document)
          : (root.ownerDocument ??
            (typeof document === 'undefined' ? null : document));
    activeElement = ownerDocument?.activeElement ?? null;
  }

  while (activeElement?.shadowRoot?.activeElement) {
    ({ activeElement } = activeElement.shadowRoot);
  }

  return activeElement;
};

/**
 * Shadow DOM-aware version of Element.closest().
 * Traverses up the DOM tree, crossing shadow DOM boundaries.
 */
export const closestShadowAware = (
  element: Element | null | undefined,
  selector: string
): Element | null => {
  if (!element) {
    return null;
  }

  let current: Element | null = element;

  while (current) {
    if (current.matches?.(selector)) {
      return current;
    }

    if (current.parentElement) {
      current = current.parentElement;
    } else if (
      current.parentNode &&
      current.parentNode.nodeType === 11 &&
      'host' in current.parentNode
    ) {
      current = (current.parentNode as ShadowRoot).host;
    } else {
      return null;
    }
  }

  return null;
};
