export const FOREIGN_CONTENTEDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])';

const ELEMENT_NODE = 1;
const DOCUMENT_FRAGMENT_NODE = 11;

export const asShadowElement = (
  target: EventTarget | null | undefined
): Element | null => {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return null;
  }

  const node = target as Node;

  if (node.nodeType === ELEMENT_NODE) return node as Element;
  if (node.parentElement) return node.parentElement;

  const parent = node.parentNode;

  return parent &&
    parent.nodeType === DOCUMENT_FRAGMENT_NODE &&
    'host' in parent
    ? (parent as ShadowRoot).host
    : null;
};

export const parentAcrossShadow = (element: Element): Element | null => {
  if (element.parentElement) return element.parentElement;

  const parent = element.parentNode;

  if (
    parent &&
    parent.nodeType === DOCUMENT_FRAGMENT_NODE &&
    'host' in parent
  ) {
    return (parent as ShadowRoot).host;
  }

  const rootNode = element.getRootNode();

  return rootNode.nodeType === DOCUMENT_FRAGMENT_NODE && 'host' in rootNode
    ? (rootNode as ShadowRoot).host
    : null;
};

export const isNonEditableAttribute = (
  element: Element | null | undefined
): boolean =>
  element?.getAttribute('contenteditable')?.toLowerCase() === 'false';

export const hasDirectOwnedEditorNode = (container: Element): boolean => {
  if (container.hasAttribute('data-editor-node')) return true;
  if (!container.querySelector('[data-editor]')) {
    return container.querySelector('[data-editor-node]') !== null;
  }

  for (const editorNode of container.querySelectorAll('[data-editor-node]')) {
    let parent = parentAcrossShadow(editorNode);
    let insideNestedEditor = false;

    while (parent && parent !== container) {
      if (parent.hasAttribute('data-editor')) {
        insideNestedEditor = true;
        break;
      }
      parent = parentAcrossShadow(parent);
    }

    if (!insideNestedEditor) return true;
  }

  return false;
};

/**
 * Finds the nearest foreign `contenteditable` ancestor strictly inside `root`,
 * ignoring wrappers that enclose `root`'s own `[data-editor-node]` children
 * (such as custom checklist items) and stopping at nested `[data-editor]` roots.
 */
export const findForeignContentEditable = (
  root: Element | null | undefined,
  target: EventTarget | null | undefined
): Element | null => {
  let current = asShadowElement(target);
  let sawOwnedEditorNode = false;
  let candidate: Element | null = null;

  while (current && current !== root) {
    if (current.hasAttribute('data-editor')) {
      return null;
    }

    if (!candidate) {
      if (current.hasAttribute('data-editor-node')) {
        sawOwnedEditorNode = true;
      }

      const ceLower = current.getAttribute('contenteditable')?.toLowerCase();

      if (
        ceLower !== undefined &&
        ceLower !== 'false' &&
        ceLower !== 'inherit' &&
        !sawOwnedEditorNode &&
        !hasDirectOwnedEditorNode(current)
      ) {
        candidate = current;
        if (!root) return candidate;
      }
    }

    current = parentAcrossShadow(current);
  }

  return !root || current === root ? candidate : null;
};

const CLOSED_SHADOW_ROOTS = new WeakMap<
  Element,
  { count: number; observed: boolean; shadowRoot: ShadowRoot }
>();

/**
 * Register a closed `ShadowRoot` against its host element so Shadow-DOM-aware
 * focus and selection helpers (`getActiveElement`, `focusedElementOnPage`,
 * `readComposedSelectionRange`) can resolve targets inside it. Ref-counted so
 * overlapping registrations never clobber each other on dispose.
 */
export const registerClosedShadowRoot = (
  host: Element,
  shadowRoot: ShadowRoot
): (() => void) => {
  if (shadowRoot.host !== host) {
    throw new Error(
      'Cannot register a ShadowRoot whose host does not match the provided element.'
    );
  }

  const existing = CLOSED_SHADOW_ROOTS.get(host);

  if (existing && existing.shadowRoot === shadowRoot) {
    existing.count += 1;
  } else {
    CLOSED_SHADOW_ROOTS.set(host, {
      count: 1,
      observed: false,
      shadowRoot,
    });
  }

  let disposed = false;

  return () => {
    if (disposed) return;
    disposed = true;
    const current = CLOSED_SHADOW_ROOTS.get(host);

    if (!current || current.shadowRoot !== shadowRoot) return;
    if (current.count > 0) current.count -= 1;
    if (current.count === 0 && !current.observed) {
      CLOSED_SHADOW_ROOTS.delete(host);
    }
  };
};

/** Non-counted observation used when a mounted editor walks enclosing shadow trees. */
export const observeClosedShadowRoot = (
  host: Element,
  shadowRoot: ShadowRoot
): void => {
  if (shadowRoot.host !== host) return;

  const existing = CLOSED_SHADOW_ROOTS.get(host);

  if (existing && existing.shadowRoot === shadowRoot) {
    existing.observed = true;
  } else {
    CLOSED_SHADOW_ROOTS.set(host, {
      count: 0,
      observed: true,
      shadowRoot,
    });
  }
};

export const getShadowRootOf = (
  host: Element | null | undefined
): ShadowRoot | null => {
  if (!host) return null;

  return host.shadowRoot ?? CLOSED_SHADOW_ROOTS.get(host)?.shadowRoot ?? null;
};

/**
 * Retrieves the deepest active element in the DOM, considering nested open and
 * registered closed shadow DOMs.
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

  while (activeElement) {
    const inner = getShadowRootOf(activeElement)?.activeElement ?? null;

    if (!inner || inner === activeElement) break;
    activeElement = inner;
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

/**
 * Collects enclosing ShadowRoots from innermost to outermost for a DOM node.
 */
export const shadowRootsAbove = (node: Node): ShadowRoot[] => {
  const roots: ShadowRoot[] = [];
  let current: Node | null = node;

  while (current) {
    const rootNode = current.getRootNode();

    if ('host' in rootNode) {
      const shadowRoot = rootNode as ShadowRoot;

      roots.push(shadowRoot);
      current = shadowRoot.host;
    } else {
      break;
    }
  }

  return roots;
};

/**
 * Reads the first composed selection range crossing enclosing ShadowRoots.
 */
export const readComposedSelectionRange = (
  node: Node,
  selection: Selection,
  shadowRoots = shadowRootsAbove(node)
): AbstractRange | null => {
  const composedSelection = selection as Selection & {
    getComposedRanges?: (
      ...args: ReadonlyArray<
        ShadowRoot | { shadowRoots?: readonly ShadowRoot[] }
      >
    ) => readonly AbstractRange[];
  };

  if (typeof composedSelection.getComposedRanges !== 'function') {
    return null;
  }

  try {
    return composedSelection.getComposedRanges({ shadowRoots })[0] ?? null;
  } catch {
    try {
      return composedSelection.getComposedRanges(...shadowRoots)[0] ?? null;
    } catch {
      return null;
    }
  }
};
