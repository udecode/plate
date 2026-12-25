import { getOrInit } from '../core/plugin-utils';
import {
  ATTR_CE,
  ATTR_FOREIGN,
  elOf,
  getAttr,
  hasAttr,
  isIdleEl,
} from './dom-tree';
import { FORM_CONTROL_TAGS, isEditableActiveTarget } from './editing-host';
import { readShadowAwareSelectionPoints } from './foreign-surface';
import { getActiveElement } from './platform';
import type { ForeignSurfaceRegistry } from './types';

/** Anchor and focus DOM node/offset pairs for a browser selection. */
export interface DOMSelectionPoints {
  readonly anchor: readonly [Node, number];
  readonly focus: readonly [Node, number];
}

/** Origin of a recorded DOM selection snapshot. */
export type DOMSelectionRecordSource = 'judged' | 'moved' | 'write';

/** Last recorded DOM selection snapshot and source for a document or shadow tree. */
export interface DOMSelectionRecord {
  readonly points: DOMSelectionPoints | null;
  readonly source: DOMSelectionRecordSource;
}

const RECORDS =
  /*#__PURE__*/
  new WeakMap<Document | ShadowRoot, DOMSelectionRecord>();

const getTree = (editable: HTMLElement, rn: Node): Document | ShadowRoot =>
  rn.nodeType === 9 || rn.nodeType === 11
    ? (rn as Document | ShadowRoot)
    : editable.ownerDocument;

/** Returns the owning Document or ShadowRoot tree for an editable host. */
export const getTreeForEditable = (editable: HTMLElement) =>
  getTree(editable, editable.getRootNode());

/** Returns whether two DOMSelectionPoints snapshots have identical anchor and focus endpoints. */
export const sameDOMSelectionPoints = (
  a: DOMSelectionPoints,
  b: DOMSelectionPoints
) =>
  a.anchor[0] === b.anchor[0] &&
  a.anchor[1] === b.anchor[1] &&
  a.focus[0] === b.focus[0] &&
  a.focus[1] === b.focus[1];

/** Reads the current anchor and focus endpoints from a DOM Selection. */
export const readDOMSelectionPoints = (
  domSel: Selection | null
): DOMSelectionPoints | null =>
  domSel && domSel.rangeCount && domSel.anchorNode && domSel.focusNode
    ? {
        anchor: [domSel.anchorNode, domSel.anchorOffset],
        focus: [domSel.focusNode, domSel.focusOffset],
      }
    : null;

/** Returns the last recorded DOM selection snapshot for a document or shadow tree. */
export const readDOMSelectionRecord = (tree: Document | ShadowRoot) =>
  RECORDS.get(tree) ?? null;

/** Records a DOM selection snapshot and its source for a document or shadow tree. */
export const recordDOMSelection = (
  tree: Document | ShadowRoot,
  points: DOMSelectionPoints | null,
  source: DOMSelectionRecordSource
) => {
  RECORDS.set(tree, { points, source });
};

/** Clears any recorded DOM selection snapshot for a document or shadow tree. */
export const forgetDOMSelectionRecord = (tree: Document | ShadowRoot) => {
  RECORDS.delete(tree);
};

/** Clears a tree's recorded DOM selection snapshot if either endpoint lies within editable or is detached. */
export function forgetDOMSelectionRecordWithin(
  tree: Document | ShadowRoot,
  editable: HTMLElement
): void {
  const pts = RECORDS.get(tree)?.points;
  if (
    pts &&
    [pts.anchor[0], pts.focus[0]].some(
      (n) => !n.isConnected || editable.contains(n)
    )
  ) {
    RECORDS.delete(tree);
  }
}

function getSelectionForRoot(
  editable: HTMLElement,
  rn: Node
): Selection | null {
  if (rn.nodeType === 11) {
    const fn = (rn as ShadowRoot & { getSelection?: () => Selection | null })
      .getSelection;
    if (typeof fn === 'function') return fn.call(rn);
  }
  const doc = editable.ownerDocument;
  return doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
}

/** Returns the ShadowRoot or Document Selection object for an editable host. */
export const getSelectionForEditable = (editable: HTMLElement) =>
  getSelectionForRoot(editable, editable.getRootNode());

/** Clones the indexed Range from a DOM Selection when available. */
export const readDOMSelectionRange = (
  domSel: Selection | null,
  index = 0
): Range | null =>
  domSel &&
  index >= 0 &&
  index < domSel.rangeCount &&
  typeof domSel.getRangeAt === 'function'
    ? domSel.getRangeAt(index).cloneRange()
    : null;

/** Removes all ranges from a DOM Selection and clears its recorded tree snapshot. */
export function clearDOMSelection(
  domSel: Selection | null,
  tree?: Document | ShadowRoot
): void {
  if (!domSel) return;
  domSel.removeAllRanges();
  if (tree) recordDOMSelection(tree, null, 'write');
}

/** Replaces a DOM Selection's ranges with the given Range. */
export function writeDOMSelectionRange(domSel: Selection, range: Range): void {
  domSel.removeAllRanges();
  domSel.addRange(range);
}

/** Writes directed anchor and focus endpoints to a DOM Selection. */
export function writeDOMSelectionPoints(
  domSel: Selection,
  aNode: Node,
  aOff: number,
  fNode: Node,
  fOff: number,
  options?: { backward?: boolean; collapseWhenEqual?: boolean; doc?: Document }
): void {
  if (
    options?.collapseWhenEqual &&
    aNode === fNode &&
    aOff === fOff &&
    typeof domSel.collapse === 'function'
  ) {
    domSel.collapse(aNode, aOff);
    return;
  }
  if (typeof domSel.setBaseAndExtent === 'function') {
    domSel.setBaseAndExtent(aNode, aOff, fNode, fOff);
    return;
  }
  const doc =
    options?.doc ??
    aNode.ownerDocument ??
    fNode.ownerDocument ??
    (aNode.nodeType === 9 ? (aNode as Document) : null);
  if (!doc) return;
  const r = doc.createRange();
  const [sN, sO, eN, eO] = options?.backward
    ? [fNode, fOff, aNode, aOff]
    : [aNode, aOff, fNode, fOff];
  r.setStart(sN, sO);
  r.setEnd(eN, eO);
  writeDOMSelectionRange(domSel, r);
}

/** Invokes Selection.modify when supported by the current browser. */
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

const isValidOffset = (node: Node, off: number) =>
  Number.isInteger(off) &&
  off >= 0 &&
  off <=
    ('data' in node ? (node as CharacterData).length : node.childNodes.length);

export { FORM_CONTROL_TAGS };

const isRo = (el: Element) => getAttr(el, 'aria-readonly') === 'true';

/** Returns whether node lives inside an editor-owned block void widget content container. */
export function isOwnedBlockVoidContentNode(
  editable: HTMLElement,
  node: Node,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  const el = editable.contains(node) ? elOf(node) : null;
  const content = el?.closest<HTMLElement>('[data-widget-content="true"]');
  const voidHost = content?.closest<HTMLElement>('[data-editor-void="true"]');
  if (!content || !voidHost || !editable.contains(voidHost)) return false;

  for (
    let cur = el, reached = false;
    cur && cur !== editable;
    cur = cur.parentElement
  ) {
    if (
      hasAttr(cur, 'data-editor-root') ||
      getAttr(cur, 'data-editor') === 'true' ||
      FORM_CONTROL_TAGS.has(cur.tagName) ||
      (!reached && hasAttr(cur, ATTR_FOREIGN))
    ) {
      return false;
    }
    if (cur === content) reached = true;
  }
  const entry = foreignSurfaces?.contains(node);
  return (
    !entry ||
    (entry.kind === 'foreign-widget' &&
      entry.element !== content &&
      entry.element.contains(content))
  );
}

function canWriteSelection(
  editable: HTMLElement,
  aNode: Node,
  aOff: number,
  fNode: Node,
  fOff: number,
  rn: Node,
  domSel: Selection,
  options?: { foreignSurfaces?: ForeignSurfaceRegistry; resetRanges?: boolean }
): boolean {
  const { foreignSurfaces, resetRanges } = options ?? {};
  const blocked = (n: Node) =>
    Boolean(
      foreignSurfaces?.contains(n) &&
      !isOwnedBlockVoidContentNode(editable, n, foreignSurfaces)
    );
  const validPt = (n: Node, o: number) =>
    editable.contains(n) && !blocked(n) && isValidOffset(n, o);
  if (
    !validPt(aNode, aOff) ||
    (!(aNode === fNode && aOff === fOff) && !validPt(fNode, fOff))
  ) {
    return false;
  }
  const doc = editable.ownerDocument;
  const shadow = rn.nodeType === 11 ? (rn as ShadowRoot) : null;
  const active = shadow ? shadow.activeElement : doc.activeElement;
  const allowsRo = (target: Element): boolean => {
    if (!isRo(editable)) return false;
    const live = resetRanges ? null : domSel.anchorNode;
    if (
      live?.isConnected &&
      !editable.contains(live) &&
      elOf(live)?.closest('[data-editor="true"]')
    ) {
      return false;
    }
    const el = getActiveElement(doc) ?? target;
    const other = el.closest('[data-editor="true"],[role="dialog"]');
    return (
      !FORM_CONTROL_TAGS.has(el.tagName) &&
      !(el as HTMLElement).isContentEditable &&
      (!other || other === editable || other.contains(editable))
    );
  };
  const idleOrRo = (el: Element | null) =>
    !el || isIdleEl(el, doc) || allowsRo(el);
  if (active) {
    return (
      active === editable ||
      (!blocked(active) &&
        (isEditableActiveTarget(editable, active) ||
          (!shadow && !editable.isConnected) ||
          (shadow ? allowsRo(active) : idleOrRo(active))))
    );
  }
  if (shadow && editable.isConnected) {
    for (let host: Element | null = shadow.host; host;) {
      const hr = host.getRootNode();
      if (hr.nodeType !== 11) {
        return doc.activeElement === host || idleOrRo(doc.activeElement);
      }
      const { activeElement: pa, host: nextHost } = hr as ShadowRoot;
      if (pa && pa !== host && !allowsRo(pa)) return false;
      host = nextHost;
    }
  }
  return true;
}

const LAST_SELECTION_ASSOC =
  /*#__PURE__*/
  new WeakMap<Document | ShadowRoot, -1 | 1>();
const UNLOCKED_INLINE_VOIDS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, Set<HTMLElement>>();

/** Restores `contenteditable="false"` on inline voids temporarily unlocked for expanded DOM ranges. */
export function restoreUnlockedInlineVoids(
  editable: HTMLElement,
  anchorNode?: Node | null,
  focusNode?: Node | null
): void {
  const unlocked = UNLOCKED_INLINE_VOIDS.get(editable);
  if (!unlocked?.size) return;
  const collapsed = !anchorNode || !focusNode || anchorNode === focusNode;
  for (const el of unlocked) {
    if (
      !el.isConnected ||
      collapsed ||
      (!el.contains(anchorNode) && !el.contains(focusNode))
    ) {
      if (el.isConnected) el.setAttribute(ATTR_CE, 'false');
      unlocked.delete(el);
    }
  }
}

/** Ref-counted suppression flag preventing virtual slot hides from clearing model selection. */
export function adjustVirtualHideSuppress(
  editable: HTMLElement,
  delta: 1 | -1
): void {
  const host = editable as HTMLElement & {
    __edVirtualHideSuppress?: boolean;
    __edVirtualHideSuppressCount?: number;
  };
  host.__edVirtualHideSuppress =
    (host.__edVirtualHideSuppressCount = Math.max(
      0,
      (host.__edVirtualHideSuppressCount ?? 0) + delta
    )) > 0;
}

/** Reads the last recorded visual soft-wrap caret side (`assoc`) for a selection tree. */
export const getRecordedSelectionAssoc = (
  tree: Document | ShadowRoot
): -1 | 1 | undefined => LAST_SELECTION_ASSOC.get(tree);

/** Safely writes anchor and focus endpoints to an editable host's DOM Selection. */
export function writeEditableDOMSelection(
  editable: HTMLElement,
  aNode: Node,
  aOff: number,
  fNode: Node,
  fOff: number,
  options?: {
    assoc?: -1 | 1;
    backward?: boolean;
    foreignSurfaces?: ForeignSurfaceRegistry;
    resetRanges?: boolean;
  }
): boolean {
  const rn = editable.getRootNode();
  const domSel = getSelectionForRoot(editable, rn);
  if (
    !domSel ||
    typeof domSel.addRange !== 'function' ||
    !canWriteSelection(editable, aNode, aOff, fNode, fOff, rn, domSel, options)
  ) {
    return false;
  }
  const tree = getTree(editable, rn);
  const pts: DOMSelectionPoints = {
    anchor: [aNode, aOff],
    focus: [fNode, fOff],
  };
  const collapsed = aNode === fNode && aOff === fOff;
  const nextAssoc = options?.assoc;
  const prevAssoc = LAST_SELECTION_ASSOC.get(tree);
  const finish = (wrote: boolean) => {
    if (nextAssoc !== undefined) LAST_SELECTION_ASSOC.set(tree, nextAssoc);
    recordDOMSelection(tree, pts, 'write');
    return wrote;
  };
  let liveCollapsed: boolean | undefined;
  const reset = options?.resetRanges;
  if (!reset && domSel.rangeCount === 1) {
    let matches = false;
    if (
      collapsed &&
      tree.nodeType !== 11 &&
      typeof domSel.getRangeAt === 'function'
    ) {
      const r = domSel.getRangeAt(0);
      liveCollapsed = r.collapsed;
      matches =
        liveCollapsed && r.startContainer === aNode && r.startOffset === aOff;
    } else {
      matches =
        domSel.anchorNode === aNode &&
        domSel.anchorOffset === aOff &&
        domSel.focusNode === fNode &&
        domSel.focusOffset === fOff;
    }
    if (matches && (nextAssoc === undefined || prevAssoc === nextAssoc)) {
      return finish(false);
    }
  }
  if (
    reset ||
    domSel.rangeCount > 1 ||
    (collapsed &&
      typeof domSel.collapse === 'function' &&
      !(liveCollapsed ?? domSel.isCollapsed))
  ) {
    const had = domSel.rangeCount;
    domSel.removeAllRanges();
    // Cycle document-order end Text node so WebKit repaints patched interior spans.
    if (reset && had && aNode !== fNode) {
      const end = options.backward ? aNode : fNode;
      const parent = end.nodeType === 3 ? end.parentElement : null;
      if (parent) {
        const next = end.nextSibling;
        (end as ChildNode).remove();
        if (next) next.before(end);
        else parent.append(end);
      }
    }
  }
  restoreUnlockedInlineVoids(
    editable,
    collapsed ? null : aNode,
    collapsed ? null : fNode
  );
  const write = () =>
    writeDOMSelectionPoints(domSel, aNode, aOff, fNode, fOff, {
      backward: options?.backward,
      collapseWhenEqual: true,
      doc: editable.ownerDocument,
    });
  write();
  if (
    !collapsed &&
    !isRo(editable) &&
    (domSel.anchorNode !== aNode || domSel.focusNode !== fNode)
  ) {
    let unlocked = false;
    for (const n of [aNode, fNode]) {
      const content = elOf(n)?.closest<HTMLElement>(
        '[data-widget-content="true"]'
      );
      const host = content?.closest<HTMLElement>(
        '[data-editor-void="true"][data-editor-inline="true"]'
      );
      if (
        content &&
        host &&
        editable.contains(host) &&
        host.querySelector(
          ':scope > [data-widget-portal="true"][contenteditable="false"]'
        )
      ) {
        const set = getOrInit(UNLOCKED_INLINE_VOIDS, editable, () => new Set());
        for (const el of [host, content]) {
          if (getAttr(el, ATTR_CE) === 'false') {
            el.removeAttribute(ATTR_CE);
            set.add(el);
            unlocked = true;
          }
        }
      }
    }
    if (unlocked) {
      domSel.removeAllRanges();
      write();
    }
  }
  return finish(true);
}

const rangeRect = (r: Range): DOMRect | null => {
  const h = r.getClientRects?.()[0] ?? r.getBoundingClientRect?.();
  return h && (h.height > 0 || h.width > 0) ? h : null;
};

/** Measures the viewport DOMRect of a collapsed range at the given DOM node and offset. */
export function collapsedRangeRect(
  doc: Document,
  node: Node,
  offset: number
): DOMRect | null {
  try {
    const r = doc.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    return rangeRect(r);
  } catch {
    return null;
  }
}

/** Measures the viewport DOMRect of the current collapsed caret inside editable. */
export function getCaretViewportRect(editable: HTMLElement): DOMRect | null {
  const tree = getTreeForEditable(editable);
  const dom = getSelectionForRoot(editable, tree);
  const inEd = (n: Node | null | undefined): n is Node =>
    Boolean(n && editable.contains(n));
  const doc = editable.ownerDocument;
  const fallback = (n: Node) => {
    const t = elOf(n);
    return t && t !== editable ? (t.getBoundingClientRect?.() ?? null) : null;
  };
  const atPoint = (n: Node, o: number) =>
    collapsedRangeRect(doc, n, o) ?? fallback(n);
  if (dom && !dom.isCollapsed && inEd(dom.focusNode)) {
    return atPoint(dom.focusNode, dom.focusOffset);
  }
  const range = readDOMSelectionRange(dom, 0);
  if (range && inEd(range.startContainer)) {
    return rangeRect(range) ?? fallback(range.startContainer);
  }
  const pts =
    'host' in tree
      ? readShadowAwareSelectionPoints(editable, dom, [tree])
      : null;
  return pts && inEd(pts.focus[0]) ? atPoint(pts.focus[0], pts.focus[1]) : null;
}
