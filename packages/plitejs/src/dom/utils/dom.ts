/**
 * Types.
 */

// Keep DOM type names explicit so Plite can talk about browser nodes and
// ranges without colliding with its own exported node/range names.
type DOMNode = globalThis.Node;
type DOMComment = globalThis.Comment;
type DOMElement = globalThis.Element;
type DOMText = globalThis.Text;
type DOMRange = globalThis.Range;
type DOMSelection = globalThis.Selection;
type DOMStaticRange = globalThis.StaticRange;

const DOMNode = globalThis.Node;
const DOMText = globalThis.Text;
const DOCUMENT_POSITION_PRECEDING = 2;
const DOCUMENT_POSITION_FOLLOWING = 4;

export type {
  DOMComment,
  DOMElement,
  DOMNode,
  DOMRange,
  DOMSelection,
  DOMStaticRange,
};

export { DOMText };

declare global {
  interface Window {
    Selection: (typeof Selection)['constructor'];
    DataTransfer: (typeof DataTransfer)['constructor'];
    Node: (typeof Node)['constructor'];
  }
}

export type DOMPoint = [Node, number];

/**
 * Returns the host window of a DOM node
 */

export const getDefaultView = (value: unknown): Window | null => {
  if (value == null || typeof value !== 'object') {
    return null;
  }

  const { ownerDocument } = value as {
    ownerDocument?: { defaultView?: Window | null };
  };

  return ownerDocument?.defaultView ?? null;
};

/**
 * Check if a DOM node is a comment node.
 */

export const isDOMComment = (value: unknown): value is DOMComment =>
  isDOMNode(value) && value.nodeType === 8;

/**
 * Check if a DOM node is an element node.
 */

export const isDOMElement = (value: unknown): value is DOMElement =>
  isDOMNode(value) && value.nodeType === 1;

type DOMWindowConstructorKey =
  | 'HTMLElement'
  | 'HTMLInputElement'
  | 'HTMLTableRowElement'
  | 'HTMLTextAreaElement'
  | 'Node';

const isDOMInstance = (
  value: unknown,
  key: DOMWindowConstructorKey
): boolean => {
  const GlobalConstructor = globalThis[key];

  if (
    typeof GlobalConstructor === 'function' &&
    value instanceof GlobalConstructor
  ) {
    return true;
  }

  const view = getDefaultView(value) as (Window & typeof globalThis) | null;

  if (!view || view === globalThis) {
    return false;
  }

  const ViewConstructor = view[key];

  return (
    typeof ViewConstructor === 'function' && value instanceof ViewConstructor
  );
};

/**
 * Check if a value is a DOM node.
 */

export const isDOMNode = (value: unknown): value is DOMNode =>
  isDOMInstance(value, 'Node');

export const isDOMHTMLElement = (value: unknown): value is HTMLElement =>
  isDOMInstance(value, 'HTMLElement');

export const isDOMInputOrTextArea = (
  value: unknown
): value is HTMLInputElement | HTMLTextAreaElement =>
  isDOMInstance(value, 'HTMLInputElement') ||
  isDOMInstance(value, 'HTMLTextAreaElement');

export const isDOMTableRowElement = (
  value: unknown
): value is HTMLTableRowElement => isDOMInstance(value, 'HTMLTableRowElement');

/**
 * Check if a value is a DOM selection.
 */

export const isDOMSelection = (value: unknown): value is DOMSelection => {
  if (value == null || typeof value !== 'object') {
    return false;
  }

  const { anchorNode } = value as { anchorNode?: unknown };
  const window = anchorNode ? getDefaultView(anchorNode) : null;
  const Selection = window?.Selection;

  return typeof Selection === 'function' && value instanceof Selection;
};

/**
 * Check if a DOM node is an element node.
 */

export const isDOMText = (value: unknown): value is DOMText =>
  isDOMNode(value) && value.nodeType === 3;

/**
 * Checks whether a paste event is a plaintext-only event.
 */

export const isPlainTextOnlyPaste = (event: ClipboardEvent) =>
  event.clipboardData &&
  event.clipboardData.getData('text/plain') !== '' &&
  event.clipboardData.types.length === 1;

/**
 * Normalize a DOM point so that it always refers to a text node.
 */

export const normalizeDOMPoint = (domPoint: DOMPoint): DOMPoint => {
  let [node, offset] = domPoint;

  // If it's an element node, its offset refers to the index of its children
  // including comment nodes, so try to find the right text child node.
  if (isDOMElement(node) && node.childNodes.length) {
    let isLast = offset === node.childNodes.length;
    let index = isLast ? offset - 1 : offset;
    [node, index] = getEditableChildAndIndex(
      node,
      index,
      isLast ? 'backward' : 'forward'
    );
    // If the editable child found is in front of input offset, we instead seek to its end
    isLast = index < offset;

    // If the node has children, traverse until we have a leaf node. Leaf nodes
    // can be either text nodes, or other void DOM nodes.
    while (isDOMElement(node) && node.childNodes.length) {
      const i = isLast ? node.childNodes.length - 1 : 0;
      node = getEditableChild(node, i, isLast ? 'backward' : 'forward');
    }

    // Determine the new offset inside the text node.
    offset = isLast && node.textContent != null ? node.textContent.length : 0;
  }

  // Return the node and offset.
  return [node, offset];
};

/**
 * Get the nearest editable child and index at `index` in a `parent`, preferring
 * `direction`.
 */

export const getEditableChildAndIndex = (
  parent: DOMElement,
  index: number,
  direction: 'forward' | 'backward'
): [DOMNode, number] => {
  if (typeof index !== 'number') {
    throw new Error('Expected index to be a number');
  }

  const { childNodes } = parent;
  let resolvedIndex = index;
  let resolvedDirection = direction;
  let child = childNodes[resolvedIndex];
  let i = resolvedIndex;
  let triedForward = false;
  let triedBackward = false;

  // While the child is a comment node, or an element node with no children,
  // keep iterating to find a sibling non-void, non-comment node.
  while (
    isDOMComment(child) ||
    (isDOMElement(child) && child.childNodes.length === 0) ||
    (isDOMElement(child) && child.getAttribute('contenteditable') === 'false')
  ) {
    if (triedForward && triedBackward) {
      break;
    }

    if (i >= childNodes.length) {
      triedForward = true;
      i = resolvedIndex - 1;
      resolvedDirection = 'backward';
      continue;
    }

    if (i < 0) {
      triedBackward = true;
      i = resolvedIndex + 1;
      resolvedDirection = 'forward';
      continue;
    }

    child = childNodes[i];
    resolvedIndex = i;
    i += resolvedDirection === 'forward' ? 1 : -1;
  }

  return [child, resolvedIndex];
};

/**
 * Get the nearest editable child at `index` in a `parent`, preferring
 * `direction`.
 */

export const getEditableChild = (
  parent: DOMElement,
  index: number,
  direction: 'forward' | 'backward'
): DOMNode => {
  const [child] = getEditableChildAndIndex(parent, index, direction);
  return child;
};

const isBlockDOMElement = (element: DOMElement) => {
  if (element.getAttribute('data-editor-node') === 'element') {
    return !element.hasAttribute('data-editor-inline');
  }

  const display =
    getDefaultView(element)
      ?.getComputedStyle(element)
      .getPropertyValue('display') ?? '';

  return (
    display !== '' &&
    display !== 'none' &&
    display !== 'contents' &&
    !display.startsWith('inline')
  );
};

export const getPlainText = (domNode: DOMNode, skip?: ReadonlySet<DOMNode>) => {
  const lines: string[] = [];
  let line: string | undefined;

  const endLine = () => {
    if (line === undefined) return;

    lines.push(line);
    line = undefined;
  };
  const visit = (node: DOMNode) => {
    if (skip?.has(node)) return;
    if (isDOMText(node)) {
      line = (line ?? '') + (node.nodeValue ?? '');
      return;
    }
    if (
      !isDOMElement(node) ||
      node.hasAttribute('data-editor-zero-width') ||
      node.hasAttribute('data-editor-spacer')
    ) {
      return;
    }
    if (node.tagName === 'BR') {
      line = `${line ?? ''}\n`;
      return;
    }

    const block = isBlockDOMElement(node);

    if (block) endLine();

    const lineCount = lines.length;

    if (node.getAttribute('data-editor-node') === 'text') line ??= '';

    node.childNodes.forEach(visit);

    if (block) endLine();
    if (
      block &&
      node.hasAttribute('data-editor-void') &&
      lines.length === lineCount
    ) {
      lines.push('');
    }
  };

  visit(domNode);
  endLine();

  return lines.join('\n');
};

const DEFAULT_CLIPBOARD_FORMAT_KEY = 'x-editor-fragment';
const catchOpeningHtmlTag = /<[A-Za-z][^<>]*?>/g;
const catchEditorFragment = /\bdata-editor-fragment\s*=\s*(["'])(.*?)\1/i;
const catchEditorFragmentFormat =
  /\bdata-editor-fragment-format\s*=\s*(["'])(.*?)\1/i;

/** Read an HTML clipboard envelope for the editor's configured format. */
export const getFragmentAttribute = (
  dataTransfer: Pick<DataTransfer, 'getData'>,
  clipboardFormatKey = DEFAULT_CLIPBOARD_FORMAT_KEY
): string | void => {
  const htmlData = dataTransfer.getData('text/html');
  const openingTags = htmlData.match(catchOpeningHtmlTag) ?? [];

  for (const tag of openingTags) {
    const fragment = tag.match(catchEditorFragment)?.[2];

    if (fragment === undefined) continue;
    const fragmentFormat = tag.match(catchEditorFragmentFormat)?.[2];

    if (
      fragmentFormat === clipboardFormatKey ||
      (fragmentFormat === undefined &&
        clipboardFormatKey === DEFAULT_CLIPBOARD_FORMAT_KEY)
    ) {
      return fragment;
    }
  }
};

const plainTextPastes = new WeakSet<object>();

export const markPlainTextPaste = (data: DataTransfer) => {
  plainTextPastes.add(data);
};

export const isPlainTextPaste = (data: object) => plainTextPastes.has(data);

const CUT_MIME_TYPE = 'application/x-editor-cut';
const catchTagName = /^<[A-Za-z][^\s/>]*/;
const catchEditorCut = /\bdata-editor-cut\s*=\s*(["'])(.*?)\1/i;

export const readClipboardCut = (
  data: Pick<DataTransfer, 'getData'>
): string | null => {
  if (isPlainTextPaste(data)) return null;

  const id = data.getData(CUT_MIME_TYPE);

  if (id) return id;

  for (const [tag] of data.getData('text/html').matchAll(catchOpeningHtmlTag)) {
    if (catchEditorFragment.test(tag)) {
      return tag.match(catchEditorCut)?.[2] ?? null;
    }
  }

  return null;
};

export const writeClipboardCut = (
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  id: string
) => {
  const html = data.getData('text/html');
  let tagged = false;

  data.setData(CUT_MIME_TYPE, id);
  if (!html) return;
  data.setData(
    'text/html',
    html.replace(catchOpeningHtmlTag, (tag) => {
      if (tagged || !catchEditorFragment.test(tag)) return tag;
      tagged = true;

      return tag.replace(catchTagName, `$& data-editor-cut="${id}"`);
    })
  );
};

export const readClipboardFragmentPayload = (
  data: Pick<DataTransfer, 'getData'> & Partial<Pick<DataTransfer, 'types'>>,
  clipboardFormatKey: string
): { source: 'html' | 'mime'; value: string } | null => {
  if (isPlainTextPaste(data)) return null;

  const mime = `application/${clipboardFormatKey}`;
  const value = data.getData(mime);

  if (value || Array.from(data.types ?? []).includes(mime)) {
    return { source: 'mime', value };
  }

  const htmlValue = getFragmentAttribute(data, clipboardFormatKey);

  return htmlValue === undefined ? null : { source: 'html', value: htmlValue };
};

/**
 * Get the dom selection from Shadow Root if possible, otherwise from the document
 */
export const getSelection = (root: Document | ShadowRoot): Selection | null => {
  const getRootSelection = (root as { getSelection?: () => Selection | null })
    .getSelection;
  const rootSelection = getRootSelection?.call(root);

  if (rootSelection) return rootSelection;

  return (root as ShadowRoot).ownerDocument?.getSelection() ?? null;
};

export const getFlatTreeParentElement = (element: Element): Element | null => {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;

  const root = element.getRootNode();
  const ShadowRootConstructor = element.ownerDocument.defaultView?.ShadowRoot;

  return ShadowRootConstructor && root instanceof ShadowRootConstructor
    ? root.host
    : null;
};

// A cross-origin frame's frameElement is null, so its document stands in for
// its page.
export const pageOf = (document: Document): Document => {
  const frame = document.defaultView?.frameElement;

  return frame ? pageOf(frame.ownerDocument) : document;
};

export const NATIVE_INTERACTIVE_CONTROL_SELECTOR =
  'input, textarea, select, button, [role="button"]';

export const FOREIGN_CONTENTEDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])';

export const CHROME_LINK_SELECTOR =
  'a[href]:not([data-editor-inline="true"]), [role="link"]:not([data-editor-inline="true"])';

export const CHROME_ARIA_WIDGET_SELECTOR = [
  'label',
  'summary',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="radiogroup"]',
  '[role="scrollbar"]',
  '[role="searchbox"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="tablist"]',
  '[role="textbox"]:not([data-editor="true"])',
  '[role="treeitem"]',
].join(', ');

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
 * @returns `true` if `otherNode` is before `node` in the document; otherwise, `false`.
 */
export const isBefore = (node: DOMNode, otherNode: DOMNode): boolean =>
  Boolean(node.compareDocumentPosition(otherNode) & getPositionPreceding(node));

/**
 * @returns `true` if `otherNode` is after `node` in the document; otherwise, `false`.
 */
export const isAfter = (node: DOMNode, otherNode: DOMNode): boolean =>
  Boolean(node.compareDocumentPosition(otherNode) & getPositionFollowing(node));

/**
 * @returns `true` if `point` is before `otherPoint` in the document, offsets
 * included; otherwise, `false`. `isBefore` compares nodes alone, so it orders
 * an element before its own text.
 */
export const isPointBefore = (
  [node, offset]: DOMPoint,
  [otherNode, otherOffset]: DOMPoint
): boolean => {
  const range = node.ownerDocument?.createRange();

  if (range) {
    try {
      range.setStart(node, offset);

      return range.comparePoint(otherNode, otherOffset) > 0;
    } catch {
      // A stale offset or a point in another tree compares by node order.
    }
  }

  return isAfter(node, otherNode);
};

const getPositionPreceding = (node: DOMNode) =>
  getDefaultView(node)
    ? DOCUMENT_POSITION_PRECEDING
    : node.DOCUMENT_POSITION_PRECEDING;

const getPositionFollowing = (node: DOMNode) =>
  getDefaultView(node)
    ? DOCUMENT_POSITION_FOLLOWING
    : node.DOCUMENT_POSITION_FOLLOWING;

/**
 * Shadow DOM-aware version of Element.closest()
 * Traverses up the DOM tree, crossing shadow DOM boundaries
 */
export const closestShadowAware = (
  element: DOMElement | null | undefined,
  selector: string
): DOMElement | null => {
  if (!element) {
    return null;
  }

  let current: DOMElement | null = element;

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
 * Shadow DOM-aware version of Node.contains()
 * Checks if a node contains another node, crossing shadow DOM boundaries
 */
export const containsShadowAware = (
  parent: DOMNode | null | undefined,
  child: DOMNode | null | undefined
): boolean => {
  if (!parent || !child) {
    return false;
  }

  if (parent.contains(child)) {
    return true;
  }

  let current: DOMNode | null = child;

  while (current) {
    if (current === parent) {
      return true;
    }

    if (current.parentNode) {
      if (current.parentNode.nodeType === 11 && 'host' in current.parentNode) {
        current = (current.parentNode as ShadowRoot).host;
      } else {
        current = current.parentNode;
      }
    } else {
      return false;
    }
  }

  return false;
};
