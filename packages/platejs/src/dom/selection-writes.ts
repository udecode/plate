import { readShadowAwareSelectionPoints } from './foreign-surface';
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

const RECORDS = new WeakMap<Document | ShadowRoot, DOMSelectionRecord>();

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
    (!pts.anchor[0].isConnected ||
      !pts.focus[0].isConnected ||
      editable.contains(pts.anchor[0]) ||
      editable.contains(pts.focus[0]))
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

/** Tag names of native form controls whose focus must not be stolen by editor selection sync. */
export const FORM_CONTROL_TAGS =
  /*#__PURE__*/
  new Set(['INPUT', 'SELECT', 'TEXTAREA']);

/** Returns whether node lives inside an editor-owned block void widget content container. */
export function isOwnedBlockVoidContentNode(
  editable: HTMLElement,
  node: Node,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  const el =
    editable.contains(node) &&
    (node.nodeType === 1 ? (node as HTMLElement) : node.parentElement);
  const content = el
    ? el.closest<HTMLElement>('[data-widget-content="true"]')
    : null;
  if (!el || !content || !editable.contains(content)) return false;
  let reached = false;
  for (
    let cur: HTMLElement | null = el;
    cur && cur !== editable;
    cur = cur.parentElement
  ) {
    if (
      cur.hasAttribute('data-editor-root') ||
      cur.getAttribute('data-editor') === 'true' ||
      FORM_CONTROL_TAGS.has(cur.tagName) ||
      (!reached && cur.hasAttribute('data-foreign-surface'))
    ) {
      return false;
    }
    if (cur === content) reached = true;
  }
  const voidHost = content.closest<HTMLElement>('[data-editor-void="true"]');
  const entry =
    voidHost && editable.contains(voidHost)
      ? foreignSurfaces?.contains(node)
      : null;
  return (
    Boolean(voidHost && editable.contains(voidHost)) &&
    (!entry ||
      (entry.kind === 'foreign-widget' &&
        entry.element.contains(content) &&
        entry.element !== content))
  );
}

function canWriteSelection(
  editable: HTMLElement,
  aNode: Node,
  aOff: number,
  fNode: Node,
  fOff: number,
  rn: Node,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  const same = aNode === fNode;
  if (!editable.contains(aNode) || (!same && !editable.contains(fNode))) {
    return false;
  }
  const blocked = (n: Node) =>
    Boolean(
      foreignSurfaces?.contains(n) &&
      !isOwnedBlockVoidContentNode(editable, n, foreignSurfaces)
    );
  if (
    (foreignSurfaces && (blocked(aNode) || (!same && blocked(fNode)))) ||
    !isValidOffset(aNode, aOff) ||
    (!(same && aOff === fOff) && !isValidOffset(fNode, fOff))
  ) {
    return false;
  }
  const doc = editable.ownerDocument;
  const shadow = rn.nodeType === 11 ? (rn as ShadowRoot) : null;
  const active = shadow ? shadow.activeElement : doc.activeElement;
  const idle = (el: Element | null) =>
    !el || el === doc.body || el === doc.documentElement;
  if (active) {
    return (
      active === editable ||
      (!blocked(active) &&
        ((!shadow && (!editable.isConnected || idle(active))) ||
          editable.contains(active)))
    );
  }
  if (shadow && editable.isConnected) {
    for (let host: Element | null = shadow.host; host;) {
      const hr = host.getRootNode();
      if (hr.nodeType !== 11) {
        return idle(doc.activeElement) || doc.activeElement === host;
      }
      const ps = hr as ShadowRoot;
      if (ps.activeElement && ps.activeElement !== host) return false;
      ({ host } = ps);
    }
  }
  return true;
}

/** Safely writes anchor and focus endpoints to an editable host's DOM Selection. */
export function writeEditableDOMSelection(
  editable: HTMLElement,
  aNode: Node,
  aOff: number,
  fNode: Node,
  fOff: number,
  options?: {
    backward?: boolean;
    foreignSurfaces?: ForeignSurfaceRegistry;
    resetRanges?: boolean;
  }
): boolean {
  const rn = editable.getRootNode();
  const domSel = getSelectionForRoot(editable, rn);
  if (
    !domSel ||
    !canWriteSelection(
      editable,
      aNode,
      aOff,
      fNode,
      fOff,
      rn,
      options?.foreignSurfaces
    )
  ) {
    return false;
  }
  const tree = getTree(editable, rn);
  const pts: DOMSelectionPoints = {
    anchor: [aNode, aOff],
    focus: [fNode, fOff],
  };
  const collapsed = aNode === fNode && aOff === fOff;
  let liveCollapsed: boolean | undefined;
  if (!options?.resetRanges && domSel.rangeCount === 1) {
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
    if (matches) {
      recordDOMSelection(tree, pts, 'write');
      return false;
    }
  }
  if (
    options?.resetRanges ||
    domSel.rangeCount > 1 ||
    (collapsed &&
      typeof domSel.collapse === 'function' &&
      !(liveCollapsed ?? domSel.isCollapsed))
  ) {
    domSel.removeAllRanges();
  }
  writeDOMSelectionPoints(domSel, aNode, aOff, fNode, fOff, {
    backward: options?.backward,
    collapseWhenEqual: true,
    doc: editable.ownerDocument,
  });
  recordDOMSelection(tree, pts, 'write');
  return true;
}

/** Measures the viewport DOMRect of the current collapsed caret inside editable. */
export function getCaretViewportRect(editable: HTMLElement): DOMRect | null {
  const tree = getTreeForEditable(editable);
  const dom = getSelectionForRoot(editable, tree);
  const inEd = (n: Node | null | undefined): n is Node =>
    Boolean(n && editable.contains(n));
  const collapseAt = (n: Node, o: number) => {
    try {
      const r = editable.ownerDocument.createRange();
      r.setStart(n, o);
      r.collapse(true);
      return r;
    } catch {
      return null;
    }
  };
  let range =
    dom && !dom.isCollapsed && inEd(dom.focusNode)
      ? collapseAt(dom.focusNode, dom.focusOffset)
      : readDOMSelectionRange(dom, 0);
  if ((!range || !inEd(range.startContainer)) && 'host' in tree) {
    const pts = readShadowAwareSelectionPoints(editable, dom, [tree]);
    if (pts && inEd(pts.focus[0])) range = collapseAt(...pts.focus);
  }
  if (!range || !inEd(range.startContainer)) return null;
  const r = range.getClientRects?.()[0] ?? range.getBoundingClientRect?.();
  if (r && (r.height > 0 || r.width > 0)) return r;
  const s = range.startContainer;
  const el = s.nodeType === 1 ? (s as HTMLElement) : s.parentElement;
  return el && el !== editable ? (el.getBoundingClientRect?.() ?? null) : null;
}
