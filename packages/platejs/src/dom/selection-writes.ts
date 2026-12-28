import { getOrInit, isFunction } from '../core/plugin-utils';
import * as DT from './dom-tree';
import {
  FORM_CONTROL_TAGS,
  isEditableActiveTarget,
  isOwnedBlockVoidContentNode,
} from './editing-host';
import { readShadowAwareSelectionPoints } from './foreign-surface';
import { getActiveElement } from './platform';
import type { ForeignSurfaceRegistry } from './types';

export { FORM_CONTROL_TAGS, isOwnedBlockVoidContentNode };

export interface DOMSelectionPoints {
  readonly anchor: readonly [Node, number];
  readonly focus: readonly [Node, number];
}

export type DOMSelectionRecordSource = 'judged' | 'moved' | 'write';

const RECORDS =
  /*#__PURE__*/
  new WeakMap<
    Document | ShadowRoot,
    {
      readonly points: DOMSelectionPoints | null;
      readonly source: DOMSelectionRecordSource;
    }
  >();
const LAST_SELECTION_ASSOC =
  /*#__PURE__*/
  new WeakMap<Document | ShadowRoot, -1 | 1>();
const UNLOCKED_INLINE_VOIDS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, Set<HTMLElement>>();
const VIRTUAL_HIDE_SUPPRESS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, number>();

export const getTreeForEditable = (
  editable: HTMLElement
): Document | ShadowRoot => {
  const rn = editable.getRootNode();
  return rn.nodeType === 9 || rn.nodeType === 11
    ? (rn as Document | ShadowRoot)
    : editable.ownerDocument;
};

export const sameDOMSelectionPoints = (
  a: DOMSelectionPoints,
  b: DOMSelectionPoints
) =>
  a.anchor[0] === b.anchor[0] &&
  a.anchor[1] === b.anchor[1] &&
  a.focus[0] === b.focus[0] &&
  a.focus[1] === b.focus[1];

export const readDOMSelectionPoints = (
  domSel: Selection | null
): DOMSelectionPoints | null =>
  domSel?.rangeCount && domSel.anchorNode && domSel.focusNode
    ? {
        anchor: [domSel.anchorNode, domSel.anchorOffset],
        focus: [domSel.focusNode, domSel.focusOffset],
      }
    : null;

export const readDOMSelectionRecord = (tree: Document | ShadowRoot) =>
  RECORDS.get(tree) ?? null;

export const recordDOMSelection = (
  tree: Document | ShadowRoot,
  points: DOMSelectionPoints | null,
  source: DOMSelectionRecordSource
) => {
  RECORDS.set(tree, { points, source });
};

export const forgetDOMSelectionRecord = (tree: Document | ShadowRoot) => {
  RECORDS.delete(tree);
};

export function forgetDOMSelectionRecordWithin(
  tree: Document | ShadowRoot,
  editable: HTMLElement
): void {
  const pts = RECORDS.get(tree)?.points;
  const hit = (n: Node) => !n.isConnected || editable.contains(n);
  if (pts && (hit(pts.anchor[0]) || hit(pts.focus[0]))) RECORDS.delete(tree);
}

function getSelectionForRoot(
  editable: HTMLElement,
  rn: Node
): Selection | null {
  if (rn.nodeType === 11) {
    const fn = (rn as ShadowRoot & { getSelection?: () => Selection | null })
      .getSelection;
    if (isFunction(fn)) return fn.call(rn);
  }
  const doc = editable.ownerDocument;
  return doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
}

export const getSelectionForEditable = (editable: HTMLElement) =>
  getSelectionForRoot(editable, editable.getRootNode());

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

export function clearDOMSelection(
  domSel: Selection | null,
  tree?: Document | ShadowRoot
): void {
  if (!domSel) return;
  domSel.removeAllRanges();
  if (tree) recordDOMSelection(tree, null, 'write');
}

export function writeDOMSelectionRange(domSel: Selection, range: Range): void {
  domSel.removeAllRanges();
  domSel.addRange(range);
}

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
  const bw = Boolean(options?.backward);
  r.setStart(bw ? fNode : aNode, bw ? fOff : aOff);
  r.setEnd(bw ? aNode : fNode, bw ? aOff : fOff);
  writeDOMSelectionRange(domSel, r);
}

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
      if (el.isConnected) el.setAttribute(DT.ATTR_CE, 'false');
      unlocked.delete(el);
    }
  }
}

export const isVirtualHideSuppressed = (editable: HTMLElement): boolean =>
  (VIRTUAL_HIDE_SUPPRESS.get(editable) ?? 0) > 0;

export function adjustVirtualHideSuppress(
  editable: HTMLElement,
  delta: 1 | -1
): void {
  const next = (VIRTUAL_HIDE_SUPPRESS.get(editable) ?? 0) + delta;
  if (next > 0) VIRTUAL_HIDE_SUPPRESS.set(editable, next);
  else VIRTUAL_HIDE_SUPPRESS.delete(editable);
}

export const resetVirtualHideSuppress = (editable: HTMLElement): void => {
  VIRTUAL_HIDE_SUPPRESS.delete(editable);
};

export const getRecordedSelectionAssoc = (
  tree: Document | ShadowRoot
): -1 | 1 | undefined => LAST_SELECTION_ASSOC.get(tree);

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
    resetRanges?: boolean | 'repaint';
  }
): boolean {
  const rn = editable.getRootNode();
  const domSel = getSelectionForRoot(editable, rn);
  if (!domSel || typeof domSel.addRange !== 'function') return false;
  const {
    assoc: nextAssoc,
    backward,
    foreignSurfaces,
    resetRanges,
  } = options ?? {};
  const collapsed = aNode === fNode && aOff === fOff;
  const doc = editable.ownerDocument;
  const ro = DT.getAttr(editable, 'aria-readonly') === 'true';
  const blocked = (n: Node) =>
    Boolean(
      foreignSurfaces?.contains(n) &&
      !isOwnedBlockVoidContentNode(editable, n, foreignSurfaces)
    );
  const validPt = (n: Node, o: number) =>
    editable.contains(n) &&
    !blocked(n) &&
    (o | 0) === o &&
    o >= 0 &&
    o <= ('data' in n ? (n as CharacterData).length : n.childNodes.length);
  if (!validPt(aNode, aOff) || (!collapsed && !validPt(fNode, fOff))) {
    return false;
  }
  const shadow = rn.nodeType === 11 ? (rn as ShadowRoot) : null;
  const active = shadow ? shadow.activeElement : doc.activeElement;
  const allowsRo = (target: Element): boolean => {
    if (!ro) return false;
    const live = resetRanges ? null : domSel.anchorNode;
    if (
      live?.isConnected &&
      !editable.contains(live) &&
      DT.elOf(live)?.closest('[data-editor="true"]')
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
    !el || DT.isIdleEl(el, doc) || allowsRo(el);
  if (active) {
    if (
      !isEditableActiveTarget(editable, active, foreignSurfaces) &&
      (blocked(active) ||
        !(
          (!shadow && !editable.isConnected) ||
          (shadow ? allowsRo(active) : idleOrRo(active))
        ))
    ) {
      return false;
    }
  } else if (shadow && editable.isConnected) {
    for (let host: Element | null = shadow.host; host;) {
      const hr = host.getRootNode();
      if (hr.nodeType !== 11) {
        if (doc.activeElement !== host && !idleOrRo(doc.activeElement)) {
          return false;
        }
        break;
      }
      const { activeElement: pa, host: nextHost } = hr as ShadowRoot;
      if (pa && pa !== host && !allowsRo(pa)) return false;
      host = nextHost;
    }
  }
  const tree = shadow ?? doc;
  const pts: DOMSelectionPoints = {
    anchor: [aNode, aOff],
    focus: [fNode, fOff],
  };
  const finish = (wrote: boolean) => {
    if (nextAssoc !== undefined) LAST_SELECTION_ASSOC.set(tree, nextAssoc);
    recordDOMSelection(tree, pts, 'write');
    return wrote;
  };
  let liveCollapsed: boolean | undefined;
  if (
    !resetRanges &&
    domSel.rangeCount === 1 &&
    (nextAssoc === undefined || LAST_SELECTION_ASSOC.get(tree) === nextAssoc)
  ) {
    let matches: boolean;
    if (collapsed && !shadow && typeof domSel.getRangeAt === 'function') {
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
    if (matches) return finish(false);
  }
  if (
    resetRanges ||
    domSel.rangeCount > 1 ||
    (collapsed &&
      typeof domSel.collapse === 'function' &&
      !(liveCollapsed ?? domSel.isCollapsed))
  ) {
    const had = domSel.rangeCount;
    domSel.removeAllRanges();
    if (resetRanges === 'repaint' && had && aNode !== fNode) {
      const end = backward ? aNode : fNode;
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
      backward,
      collapseWhenEqual: true,
      doc,
    });
  write();
  if (
    !collapsed &&
    !ro &&
    (domSel.anchorNode !== aNode || domSel.focusNode !== fNode)
  ) {
    let unlocked = false;
    for (const n of [aNode, fNode]) {
      const content = DT.elOf(n)?.closest<HTMLElement>(
        `[${DT.ATTR_WIDGET_CONTENT}="true"]`
      );
      const host = content?.closest<HTMLElement>(
        '[data-editor-void="true"][data-editor-inline="true"]'
      );
      if (
        content &&
        host &&
        editable.contains(host) &&
        host.querySelector(
          `:scope > [${DT.ATTR_WIDGET_PORTAL}="true"][${DT.ATTR_CE}="false"]`
        )
      ) {
        const set = getOrInit(UNLOCKED_INLINE_VOIDS, editable, () => new Set());
        for (const el of [host, content]) {
          if (DT.getAttr(el, DT.ATTR_CE) === 'false') {
            el.removeAttribute(DT.ATTR_CE);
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

const nonEmptyRect = (r: DOMRect | null | undefined): DOMRect | null =>
  r && (r.height > 0 || r.width > 0) ? r : null;

export const rangeRect = (r: Range, stop?: Element): DOMRect | null => {
  const h =
    nonEmptyRect(r.getBoundingClientRect?.()) ??
    nonEmptyRect(r.getClientRects?.()[0]);
  if (h || !r.collapsed) return h;
  const el = DT.elOf(r.startContainer);
  return el && el !== stop ? nonEmptyRect(el.getBoundingClientRect?.()) : null;
};

export function collapsedRangeRect(
  doc: Document,
  node: Node,
  offset: number,
  stop?: Element
): DOMRect | null {
  try {
    const r = doc.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    return rangeRect(r, stop);
  } catch {
    return null;
  }
}

export function getCaretViewportRect(editable: HTMLElement): DOMRect | null {
  const tree = getTreeForEditable(editable);
  const dom = getSelectionForRoot(editable, tree);
  const inEd = (n: Node | null | undefined): n is Node =>
    Boolean(n && editable.contains(n));
  const doc = editable.ownerDocument;
  if (dom && !dom.isCollapsed && inEd(dom.focusNode)) {
    return collapsedRangeRect(doc, dom.focusNode, dom.focusOffset, editable);
  }
  const range = readDOMSelectionRange(dom, 0);
  if (range && inEd(range.startContainer)) return rangeRect(range, editable);
  const pts =
    'host' in tree
      ? readShadowAwareSelectionPoints(editable, dom, [tree])
      : null;
  return pts && inEd(pts.focus[0])
    ? collapsedRangeRect(doc, pts.focus[0], pts.focus[1], editable)
    : null;
}
