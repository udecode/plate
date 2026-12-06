import {
  containsShadowAware,
  type DOMSelectionPoints,
  getSelection,
  writeDOMSelection,
} from '../../dom/plite-dom.internal';
import { readComposedSelectionRange } from '../../facade';

export const isEditableElementFocused = (element: globalThis.Element) => {
  const frameDocument =
    'contentDocument' in element
      ? (element as HTMLIFrameElement).contentDocument
      : null;
  const inner = element.shadowRoot ?? frameDocument;

  if (inner?.activeElement && inner.activeElement !== frameDocument?.body) {
    return false;
  }

  let node: globalThis.Element = element;

  for (;;) {
    const tree = node.getRootNode() as Document | ShadowRoot;

    if (tree.activeElement !== node) return false;
    if ('host' in tree) {
      node = tree.host;
      continue;
    }

    const frame = tree.defaultView?.frameElement;

    if (!frame) return true;
    node = frame;
  }
};

export const isNestedEditableOrInput = (
  root: globalThis.Element,
  node: globalThis.Node | null
) => {
  const startNode =
    node?.nodeType === 1
      ? (node as globalThis.Element)
      : (node?.parentElement ??
        (node?.parentNode && 'host' in node.parentNode
          ? (node.parentNode as ShadowRoot).host
          : null));
  let current = startNode;

  while (current && current !== root) {
    const tag = current.tagName;
    const ce = current.getAttribute('contenteditable');

    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      current.hasAttribute('data-editor') ||
      (ce !== null && ce.toLowerCase() !== 'false')
    ) {
      return true;
    }

    const rootNode = current.getRootNode();
    current =
      current.parentElement ??
      ('host' in rootNode ? (rootNode.host as globalThis.Element) : null);
  }

  return false;
};

const isNodeOwnedByRoot = (
  root: globalThis.Element,
  node: globalThis.Node | null
) =>
  !!node &&
  containsShadowAware(root, node) &&
  !isNestedEditableOrInput(root, node);

const isSelectionOwnedByRoot = (
  root: globalThis.Element,
  selection: globalThis.Selection | null
) => {
  if (!selection) return false;

  if (
    isNodeOwnedByRoot(root, selection.anchorNode) ||
    isNodeOwnedByRoot(root, selection.focusNode)
  ) {
    return true;
  }

  const rootNode = root.getRootNode();

  if (!('host' in rootNode)) {
    return false;
  }

  const composed = readComposedSelectionRange(root, selection);

  return (
    !!composed &&
    (isNodeOwnedByRoot(root, composed.startContainer) ||
      isNodeOwnedByRoot(root, composed.endContainer))
  );
};

export const writeFocusedDOMSelection = (
  editable: HTMLElement,
  points: DOMSelectionPoints
): boolean => {
  if (!isEditableElementFocused(editable)) return false;
  if (
    !isNodeOwnedByRoot(editable, points.anchor[0]) ||
    !isNodeOwnedByRoot(editable, points.focus[0])
  ) {
    return false;
  }

  const tree = editable.getRootNode() as Document | ShadowRoot;

  writeDOMSelection(tree, points);

  return true;
};

export const clearOwnedDOMSelection = (
  editable: HTMLElement,
  {
    extraOwnedRoot,
    policy = 'focused',
    restore = null,
  }: Readonly<{
    extraOwnedRoot?: globalThis.Element | null;
    policy?: 'focused' | 'owned';
    restore?: DOMSelectionPoints | null;
  }> = {}
): boolean => {
  const focused = isEditableElementFocused(editable);

  if (policy === 'focused' && !focused) return false;

  const tree = editable.getRootNode() as Document | ShadowRoot;
  const selection = getSelection(tree);

  if (
    !isSelectionOwnedByRoot(editable, selection) &&
    !(extraOwnedRoot && isSelectionOwnedByRoot(extraOwnedRoot, selection))
  ) {
    return false;
  }

  const nextPoints =
    restore &&
    focused &&
    restore.anchor[0].isConnected &&
    restore.focus[0].isConnected
      ? restore
      : null;

  writeDOMSelection(tree, nextPoints);

  return true;
};
