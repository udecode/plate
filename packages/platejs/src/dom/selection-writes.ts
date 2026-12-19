import type { ForeignSurfaceRegistry } from './types';

/** Pair of browser DOM anchor and focus node-offset tuples. */
export interface DOMSelectionPoints {
  readonly anchor: readonly [Node, number];
  readonly focus: readonly [Node, number];
}

/** Origin classifying how a DOM selection record was produced. */
export type DOMSelectionRecordSource = 'judged' | 'moved' | 'write';

/** Last recorded DOM selection points and source for a document or shadow root. */
export interface DOMSelectionRecord {
  readonly points: DOMSelectionPoints | null;
  readonly source: DOMSelectionRecordSource;
}

const DOM_SELECTION_RECORDS = new WeakMap<
  Document | ShadowRoot,
  DOMSelectionRecord
>();

function getTreeForRoot(
  editable: HTMLElement,
  rootNode: Node
): Document | ShadowRoot {
  return rootNode.nodeType === 9 || rootNode.nodeType === 11
    ? (rootNode as Document | ShadowRoot)
    : editable.ownerDocument;
}

/** Returns the owning `Document` or `ShadowRoot` tree containing an editable element. */
export function getTreeForEditable(
  editable: HTMLElement
): Document | ShadowRoot {
  return getTreeForRoot(editable, editable.getRootNode());
}

/** Checks whether two DOM selection point pairs reference identical nodes and offsets. */
export function sameDOMSelectionPoints(
  a: DOMSelectionPoints,
  b: DOMSelectionPoints
): boolean {
  return (
    a.anchor[0] === b.anchor[0] &&
    a.anchor[1] === b.anchor[1] &&
    a.focus[0] === b.focus[0] &&
    a.focus[1] === b.focus[1]
  );
}

/** Reads anchor and focus node-offset tuples from a browser `Selection`, or null if empty. */
export function readDOMSelectionPoints(
  domSel: Selection | null
): DOMSelectionPoints | null {
  if (
    !domSel ||
    domSel.rangeCount === 0 ||
    !domSel.anchorNode ||
    !domSel.focusNode
  ) {
    return null;
  }
  return {
    anchor: [domSel.anchorNode, domSel.anchorOffset],
    focus: [domSel.focusNode, domSel.focusOffset],
  };
}

/** Returns the last recorded DOM selection entry for a document or shadow root. */
export function readDOMSelectionRecord(
  tree: Document | ShadowRoot
): DOMSelectionRecord | null {
  return DOM_SELECTION_RECORDS.get(tree) ?? null;
}

/** Records the latest DOM selection points and source for a document or shadow root. */
export function recordDOMSelection(
  tree: Document | ShadowRoot,
  points: DOMSelectionPoints | null,
  source: DOMSelectionRecordSource
): void {
  DOM_SELECTION_RECORDS.set(tree, { points, source });
}

/** Removes any stored DOM selection record for a document or shadow root. */
export function forgetDOMSelectionRecord(tree: Document | ShadowRoot): void {
  DOM_SELECTION_RECORDS.delete(tree);
}

/** Clears the stored DOM selection record when its endpoints fall inside an editable. */
export function forgetDOMSelectionRecordWithin(
  tree: Document | ShadowRoot,
  editable: HTMLElement
): void {
  const rec = DOM_SELECTION_RECORDS.get(tree);
  if (
    rec?.points &&
    (editable.contains(rec.points.anchor[0]) ||
      editable.contains(rec.points.focus[0]))
  ) {
    DOM_SELECTION_RECORDS.delete(tree);
  }
}

function getSelectionForRoot(
  editable: HTMLElement,
  rootNode: Node
): Selection | null {
  if (rootNode.nodeType === 11) {
    const shadowGetSelection = (
      rootNode as ShadowRoot & { getSelection?: () => Selection | null }
    ).getSelection;
    if (typeof shadowGetSelection === 'function') {
      return shadowGetSelection.call(rootNode);
    }
  }
  const doc = editable.ownerDocument;
  return doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
}

/** Returns the active browser `Selection` for an editable, supporting shadow roots. */
export function getSelectionForEditable(
  editable: HTMLElement
): Selection | null {
  return getSelectionForRoot(editable, editable.getRootNode());
}

/** Checks whether `domSel` holds a single collapsed range at `(node, offset)` without reading `anchorNode` (which forces layout after DOM mutation). */
export function matchesCollapsedDOMSelection(
  domSel: Selection | null | undefined,
  node: Node | null,
  offset: number
): boolean {
  if (!domSel || !node || domSel.rangeCount !== 1) return false;
  const r = readDOMSelectionRange(domSel);
  if (r) {
    return r.collapsed && r.startContainer === node && r.startOffset === offset;
  }
  return (
    domSel.isCollapsed &&
    domSel.anchorNode === node &&
    domSel.anchorOffset === offset
  );
}

/** Returns a detached clone of the live DOM Selection range for read-only geometry/inspection. */
export function readDOMSelectionRange(
  domSel: Selection | null,
  index = 0
): Range | null {
  if (
    !domSel ||
    index < 0 ||
    index >= domSel.rangeCount ||
    typeof domSel.getRangeAt !== 'function'
  ) {
    return null;
  }
  return domSel.getRangeAt(index).cloneRange();
}

/** Returns a detached clone of the live DOM Selection range for read-only geometry/inspection. */
export function readEditableDOMSelectionRange(
  editable: HTMLElement,
  index = 0
): Range | null {
  return readDOMSelectionRange(getSelectionForEditable(editable), index);
}

/** Clears all ranges on a browser selection and optionally records the cleared state. */
export function clearDOMSelection(
  domSel: Selection | null,
  tree?: Document | ShadowRoot
): void {
  if (!domSel) return;
  domSel.removeAllRanges();
  if (tree) {
    recordDOMSelection(tree, null, 'write');
  }
}

/** Applies anchor and focus DOM endpoints onto a browser `Selection` instance. */
export function writeDOMSelectionPoints(
  domSel: Selection,
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number,
  options?: {
    backward?: boolean;
    collapseWhenEqual?: boolean;
    doc?: Document;
  }
): void {
  if (
    options?.collapseWhenEqual &&
    anchorNode === focusNode &&
    anchorOffset === focusOffset &&
    typeof domSel.collapse === 'function'
  ) {
    domSel.collapse(anchorNode, anchorOffset);
    return;
  }
  if (typeof domSel.setBaseAndExtent === 'function') {
    domSel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
    return;
  }
  const ownerDoc =
    options?.doc ??
    anchorNode.ownerDocument ??
    focusNode.ownerDocument ??
    (anchorNode.nodeType === 9 ? (anchorNode as Document) : null);
  if (!ownerDoc) return;
  const range = ownerDoc.createRange();
  const [startNode, startOffset, endNode, endOffset] = options?.backward
    ? [focusNode, focusOffset, anchorNode, anchorOffset]
    : [anchorNode, anchorOffset, focusNode, focusOffset];
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  domSel.removeAllRanges();
  domSel.addRange(range);
}

/** Replaces a browser selection's ranges with a single DOM `Range`. */
export function writeDOMSelectionRange(domSel: Selection, range: Range): void {
  domSel.removeAllRanges();
  domSel.addRange(range);
}

/** Invokes `Selection.modify` when supported by the browser and returns whether it ran. */
export function modifyDOMSelection(
  domSel: Selection,
  alter: string,
  direction: string,
  granularity: string
): boolean {
  if (typeof domSel.modify !== 'function') return false;
  domSel.modify(alter, direction, granularity);
  return true;
}

function isValidDOMOffset(node: Node, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0) return false;
  const maxOffset =
    node.nodeType === 3 ||
    node.nodeType === 4 ||
    node.nodeType === 7 ||
    node.nodeType === 8
      ? (node as CharacterData).length
      : node.childNodes.length;
  return offset <= maxOffset;
}

const FORM_CONTROL_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);

/** Checks whether a DOM node resides inside an editor-owned void widget content container. */
export function isOwnedBlockVoidContentNode(
  editable: HTMLElement,
  node: Node,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  if (!editable.contains(node)) return false;
  const el = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
  if (!el || !editable.contains(el)) return false;
  const content = el.closest<HTMLElement>('[data-widget-content="true"]');
  if (!content || !editable.contains(content)) return false;

  let reachedContent = false;
  let cur: HTMLElement | null = el;
  while (cur && cur !== editable) {
    if (
      cur.hasAttribute('data-editor-root') ||
      cur.getAttribute('data-editor') === 'true' ||
      FORM_CONTROL_TAGS.has(cur.tagName)
    ) {
      return false;
    }
    if (!reachedContent && cur.hasAttribute('data-foreign-surface')) {
      return false;
    }
    if (cur === content) reachedContent = true;
    cur = cur.parentElement;
  }

  const voidHost = content.closest<HTMLElement>('[data-editor-void="true"]');
  if (!voidHost || !editable.contains(voidHost)) {
    return false;
  }

  const entry = foreignSurfaces?.contains(node);
  if (
    entry &&
    (entry.kind !== 'foreign-widget' ||
      !entry.element.contains(content) ||
      entry.element === content)
  ) {
    return false;
  }

  return true;
}

function canWriteEditableDOMSelection(
  editable: HTMLElement,
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number,
  rootNode: Node,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  const sameNode = anchorNode === focusNode;
  if (
    !editable.contains(anchorNode) ||
    (!sameNode && !editable.contains(focusNode))
  ) {
    return false;
  }
  const isBlockedForeign = (node: Node): boolean =>
    Boolean(
      foreignSurfaces?.contains(node) &&
      !isOwnedBlockVoidContentNode(editable, node, foreignSurfaces)
    );
  if (
    foreignSurfaces &&
    (isBlockedForeign(anchorNode) || (!sameNode && isBlockedForeign(focusNode)))
  ) {
    return false;
  }
  if (
    !isValidDOMOffset(anchorNode, anchorOffset) ||
    (!(sameNode && anchorOffset === focusOffset) &&
      !isValidDOMOffset(focusNode, focusOffset))
  ) {
    return false;
  }

  const doc = editable.ownerDocument;
  if (rootNode.nodeType === 11) {
    const shadowRoot = rootNode as ShadowRoot;
    const shadowActive = shadowRoot.activeElement;
    if (shadowActive) {
      if (shadowActive !== editable) {
        if (foreignSurfaces && isBlockedForeign(shadowActive)) return false;
        if (!editable.contains(shadowActive)) return false;
      }
    } else if (editable.isConnected) {
      let host: Element | null = shadowRoot.host;
      while (host) {
        const hostRoot = host.getRootNode();
        if (hostRoot.nodeType === 11) {
          const parentShadow = hostRoot as ShadowRoot;
          const parentActive = parentShadow.activeElement;
          if (parentActive && parentActive !== host) {
            return false;
          }
          ({ host } = parentShadow);
        } else {
          const docActive = doc.activeElement;
          if (
            docActive &&
            docActive !== doc.body &&
            docActive !== doc.documentElement &&
            docActive !== host
          ) {
            return false;
          }
          break;
        }
      }
    }
    return true;
  }

  const active = doc.activeElement;
  if (active && active !== editable) {
    if (foreignSurfaces && isBlockedForeign(active)) {
      return false;
    }
    if (
      editable.isConnected &&
      active !== doc.body &&
      active !== doc.documentElement &&
      !editable.contains(active)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Editable-scoped DOM selection write gate for `platejs` vNext.
 * Refuses writes outside `editable`, into registered foreign surfaces, or when
 * focus belongs to another interactive surface.
 */
export function writeEditableDOMSelection(
  editable: HTMLElement,
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number,
  options?: {
    backward?: boolean;
    foreignSurfaces?: ForeignSurfaceRegistry;
    resetRanges?: boolean;
  }
): boolean {
  const rootNode = editable.getRootNode();
  const domSel = getSelectionForRoot(editable, rootNode);
  if (!domSel) return false;
  if (
    !canWriteEditableDOMSelection(
      editable,
      anchorNode,
      anchorOffset,
      focusNode,
      focusOffset,
      rootNode,
      options?.foreignSurfaces
    )
  ) {
    return false;
  }
  const tree = getTreeForRoot(editable, rootNode);
  const writtenPoints: DOMSelectionPoints = {
    anchor: [anchorNode, anchorOffset],
    focus: [focusNode, focusOffset],
  };
  const isCollapsedTarget =
    anchorNode === focusNode && anchorOffset === focusOffset;
  let liveCollapsed: boolean | undefined;

  if (
    isCollapsedTarget &&
    !options?.resetRanges &&
    tree.nodeType !== 11 &&
    domSel.rangeCount === 1 &&
    typeof domSel.getRangeAt === 'function'
  ) {
    const liveRange = domSel.getRangeAt(0);
    liveCollapsed = liveRange.collapsed;
    if (liveCollapsed && liveRange.startContainer === anchorNode) {
      if (liveRange.startOffset === anchorOffset) {
        recordDOMSelection(tree, writtenPoints, 'write');
        return false;
      }
      if (
        anchorNode.nodeType === 3 &&
        anchorOffset >= 0 &&
        anchorOffset <= (anchorNode as globalThis.Text).length
      ) {
        liveRange.setStart(anchorNode, anchorOffset);
        liveRange.collapse(true);
        recordDOMSelection(tree, writtenPoints, 'write');
        return true;
      }
    }
  } else if (
    !options?.resetRanges &&
    domSel.rangeCount === 1 &&
    domSel.anchorNode === anchorNode &&
    domSel.anchorOffset === anchorOffset &&
    domSel.focusNode === focusNode &&
    domSel.focusOffset === focusOffset
  ) {
    recordDOMSelection(tree, writtenPoints, 'write');
    return false;
  }

  if (isCollapsedTarget && typeof domSel.collapse === 'function') {
    if (
      options?.resetRanges ||
      domSel.rangeCount > 1 ||
      (liveCollapsed !== undefined ? !liveCollapsed : !domSel.isCollapsed)
    ) {
      domSel.removeAllRanges();
    }
    domSel.collapse(anchorNode, anchorOffset);
  } else if (typeof domSel.setBaseAndExtent === 'function') {
    if (options?.resetRanges || domSel.rangeCount > 1) {
      domSel.removeAllRanges();
    }
    domSel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  } else {
    const range = editable.ownerDocument.createRange();
    const [startNode, startOffset, endNode, endOffset] = options?.backward
      ? [focusNode, focusOffset, anchorNode, anchorOffset]
      : [anchorNode, anchorOffset, focusNode, focusOffset];
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    domSel.removeAllRanges();
    domSel.addRange(range);
  }
  recordDOMSelection(tree, writtenPoints, 'write');
  return true;
}
