import * as C from '../../core';
import * as DT from '../dom-tree';
import { extractWidgetParts } from '../hole-tracker.internal';
import type { EditorDomElement } from '../types';

const TABLE_SECTIONS =
  /*#__PURE__*/
  new Set(['TBODY', 'TFOOT', 'THEAD']);
export const SYNC_REASON = 'data-editor-dom-sync-reason';
const PRESERVED_TEXT_HOST_ATTR_RE =
  /^data-editor-(?:node(?:-key)?|dom-sync|leaf|length|string|text-flow(?:-host)?)$/;

export const keyOf = (
  el: EditorDomElement | null | undefined,
  rk?: (n: C.Descendant) => C.NodeKey
): C.NodeKey | undefined =>
  el
    ? (el.__edKey ??
      (el.__edNode && rk ? (el.__edKey = rk(el.__edNode)) : undefined))
    : undefined;

export function safeRemoveNode(node: ChildNode | null | undefined): void {
  if (!node?.parentNode) return;
  const doc = node.ownerDocument;
  const active = doc?.activeElement;
  if (
    active &&
    active.nodeType === 1 &&
    typeof (active as HTMLElement).blur === 'function' &&
    !DT.isIdleEl(active, doc) &&
    node.contains(active) &&
    !active.closest('[data-editor-external-text]')
  ) {
    try {
      (active as HTMLElement).blur();
    } catch {
      // Ignore detached active element blur errors.
    }
  }
  try {
    node.remove();
  } catch {
    // Ignore already detached nodes.
  }
}

export const isRootChrome = (el: Element) =>
  DT.getAttr(el, 'data-editor-root-chrome-ignore') === 'true';

export const isEditorChrome = (el: Element) =>
  isRootChrome(el) || DT.hasAttr(el, 'data-node-selection-highlight');

export const getChildAt = (
  chunks: C.ChunkedList<C.Descendant> | null,
  arr: readonly C.Descendant[] | null | undefined,
  i: number
): C.Descendant | undefined => (chunks ? C.chunkedGet(chunks, i) : arr?.[i]);

export function findDescendantEl(
  parent: HTMLElement,
  skip: (el: HTMLElement) => boolean,
  match: (el: HTMLElement) => boolean
): HTMLElement | null {
  for (const sub of parent.children as Iterable<HTMLElement>) {
    if (skip(sub)) continue;
    if (match(sub)) return sub;
    const nested = findDescendantEl(sub, skip, match);
    if (nested) return nested;
  }
  return null;
}

const findWidgetParts = (el: EditorDomElement) => {
  const { contentDOM, portalEl } = extractWidgetParts(el);
  return [contentDOM ?? el.__edWidgetContent ?? null, portalEl] as const;
};

const isIgnoredWrapperSibling = (el: Element): boolean =>
  el.tagName === 'COLGROUP' ||
  isRootChrome(el) ||
  DT.hasAttr(el, 'data-table-overlay') ||
  DT.hasAttr(el, 'data-table-floating-toolbar') ||
  DT.hasAttr(el, 'data-editor-ignore');

const findContent = (parent: HTMLElement, wrapped: boolean) =>
  findDescendantEl(
    parent,
    (c) =>
      DT.isEditorElementHost(c) ||
      (wrapped ? isIgnoredWrapperSibling(c) : DT.isOutsideContent(c)),
    (c) =>
      wrapped
        ? DT.getAttr(c, 'data-dom-content') === 'true'
        : DT.isReparentedCellContent(c)
  );

const nonWidgetContentContainer = (el: HTMLElement): HTMLElement => {
  if (DT.hasAttr(el, DT.ATTR_WRAPPERS)) return findContent(el, true) ?? el;
  if (el.tagName === 'TABLE') {
    for (const c of el.children as unknown as Iterable<HTMLElement>) {
      if (!isIgnoredWrapperSibling(c)) return c.tagName === 'TBODY' ? c : el;
    }
  }
  return /^(?:TD|TH)$/i.test(
    el.tagName || DT.getAttr(el, DT.ATTR_TYPE) || ''
  ) &&
    DT.isElDom(el) &&
    !DT.isReparentedCellContent(el)
    ? (findContent(el, false) ?? el)
    : el;
};

export const getContentContainer = (el: HTMLElement): HTMLElement =>
  (DT.isWidgetHost(el) ? findWidgetParts(el)[0] : null) ??
  nonWidgetContentContainer(el);

const domKey = (el: Element) =>
  DT.getAttr(el, DT.ATTR_NODE_KEY) ??
  DT.getAttr(el, 'data-node-key') ??
  DT.getAttr(el, DT.ATTR_WIDGET_KEY);

export function isSelfHostWrapper(
  el: HTMLElement,
  hostEl?: HTMLElement
): boolean {
  if (TABLE_SECTIONS.has(el.tagName)) return true;
  const hostKey = hostEl && domKey(hostEl);
  return Boolean(hostKey && domKey(el) === hostKey);
}

interface SlicedContentState {
  ordered: HTMLElement[];
  readonly reslice: () => void;
  readonly restore: () => void;
  readonly slices: Set<{
    readonly from: number;
    readonly host: HTMLElement;
    readonly to: number;
  }>;
}

export interface SlicedContentDOM extends HTMLElement {
  __edSliceState?: SlicedContentState;
}

export function collectContentDOMChildren(
  contentDOM: HTMLElement
): HTMLElement[] {
  const state = (contentDOM as SlicedContentDOM).__edSliceState;
  const children = Array.from(contentDOM.children) as HTMLElement[];
  return state ? [...new Set([...state.ordered, ...children])] : children;
}

export const holeChildren = (el: HTMLElement): Iterable<Element> =>
  (el as SlicedContentDOM).__edSliceState
    ? collectContentDOMChildren(el)
    : el.children;

export function collectDirectChildElements(
  container: HTMLElement,
  hostEl?: HTMLElement
): HTMLElement[] {
  const out: HTMLElement[] = [];
  scanDirectChildren(container, hostEl, out);
  return out;
}

function scanDirectChildren(
  container: HTMLElement,
  hostEl: HTMLElement | undefined,
  target: HTMLElement[] | number
): HTMLElement | null {
  let seen = 0;
  const scan = (parent: HTMLElement): HTMLElement | null => {
    for (const child of holeChildren(parent) as Iterable<HTMLElement>) {
      if (DT.isOutsideContent(child)) continue;
      if (
        (!DT.isWidgetHost(child) && DT.isReparentedCellContent(child)) ||
        isSelfHostWrapper(child, hostEl) ||
        (!DT.isEditorElementHost(child) &&
          !DT.hasAttr(child, 'data-editor-hidden-slot'))
      ) {
        const nested = scan(child);
        if (nested) return nested;
      } else if (typeof target !== 'number') target.push(child);
      else if (seen === target) return child;
      else seen += 1;
    }
    return null;
  };
  return scan(container);
}

export const isNonLeafChromeNode = (
  node: Node,
  isFrameworkNode?: (node: Node) => boolean
): boolean => {
  if (node.nodeType !== 1) return false;
  const h = node as HTMLElement;
  return (
    DT.isEditorElementHost(h) ||
    DT.hasAttr(h, DT.ATTR_WIDGET_PORTAL) ||
    DT.hasAttr(h, 'data-editor-slot') ||
    DT.isDecorationChrome(h) ||
    DT.hasAttr(h, 'data-editor-placeholder') ||
    isEditorChrome(h) ||
    Boolean(isFrameworkNode?.(h))
  );
};

export const collectOwnLeafTextNodes = (
  container: HTMLElement
): globalThis.Text[] =>
  DT.collectTextNodesInSubtree(getContentContainer(container), []);

export function descendDomPath(
  blockEl: HTMLElement,
  blockModel: C.Descendant | undefined,
  relPath: C.Path,
  stopOnMissing: boolean
): {
  readonly dom: HTMLElement;
  readonly model: C.Descendant | undefined;
} | null {
  let curDom = blockEl;
  let curModel = blockModel;
  for (let depth = 0; depth < relPath.length - 1; depth += 1) {
    const childIdx = relPath[depth];
    const [c, p] = DT.isWidgetHost(curDom)
      ? findWidgetParts(curDom)
      : [null, null];
    const container = c ?? nonWidgetContentContainer(curDom);
    let elemOrdinal = childIdx;
    if (C.isElementNode(curModel)) {
      elemOrdinal = 0;
      for (let i = 0; i < childIdx && i < curModel.children.length; i += 1) {
        if (C.isElementNode(curModel.children[i])) elemOrdinal += 1;
      }
      curModel = curModel.children[childIdx];
    }
    const portal =
      p && p !== curDom && c && (!c.isConnected || c.style.display === 'none')
        ? p
        : null;
    const first = portal ?? container;
    const fallback = portal ? container : p;
    const nextDom =
      scanDirectChildren(first, curDom, elemOrdinal) ??
      (fallback && fallback !== first && (portal || fallback !== curDom)
        ? scanDirectChildren(fallback, curDom, elemOrdinal)
        : null);
    if (!nextDom) {
      if (stopOnMissing) return null;
      break;
    }
    curDom = nextDom;
  }
  return { dom: curDom, model: curModel };
}

const attrsOk = (el: Element, ok: (n: string) => boolean) =>
  el.getAttributeNames().every(ok);

export function getWrappedPlainTextNode(
  host: HTMLElement
): globalThis.Text | null {
  let el = host;
  if (el.tagName !== 'SPAN' || el.childNodes.length !== 1) return null;
  if (DT.isTextHost(el)) {
    if (!attrsOk(el, (n) => PRESERVED_TEXT_HOST_ATTR_RE.test(n))) return null;
    if (DT.isTextDOM(el.firstChild)) return el.firstChild;
    el = el.firstElementChild as HTMLElement;
    if (el?.tagName !== 'SPAN') return null;
  }
  return DT.getAttr(el, 'data-editor-string') === 'true' &&
    attrsOk(el, (n) => n === 'data-editor-string' || n === 'data-editor-length')
    ? (DT.getSingleTextChild(el) ?? null)
    : null;
}

export function resolveLeafTextNode(
  blockEl: EditorDomElement,
  leafPathInBlock: C.Path,
  blockModel?: C.Descendant
): globalThis.Text | null {
  if (
    leafPathInBlock.length === 1 &&
    !leafPathInBlock[0] &&
    blockEl.childNodes.length === 1
  ) {
    if (blockEl.__edTextNode && blockEl.contains(blockEl.__edTextNode)) {
      return blockEl.__edTextNode;
    }
    const fc = blockEl.firstChild;
    const found =
      fc?.nodeType === 3
        ? (fc as globalThis.Text)
        : fc?.nodeType === 1
          ? getWrappedPlainTextNode(fc as HTMLElement)
          : null;
    if (found) return (blockEl.__edTextNode = found);
  }
  const descended = descendDomPath(blockEl, blockModel, leafPathInBlock, true);
  if (!descended) return null;
  const ownTextNodes = collectOwnLeafTextNodes(
    getContentContainer(descended.dom)
  );
  const leafIdx = leafPathInBlock.at(-1) ?? 0;
  const { model } = descended;
  if (!C.isElementNode(model)) {
    return ownTextNodes[leafIdx] ?? ownTextNodes[0] ?? null;
  }
  const targetLeaf = model.children[leafIdx];
  if (!C.isTextNode(targetLeaf) || !targetLeaf.text) return null;
  let textOrdinal = 0;
  for (let i = 0; i < leafIdx && i < model.children.length; i += 1) {
    const s = model.children[i];
    if (C.isTextNode(s) && s.text) textOrdinal += 1;
  }
  for (const tn of ownTextNodes) {
    if (tn.parentElement && DT.isZeroWidth(tn.parentElement)) continue;
    if (!textOrdinal) return tn;
    textOrdinal -= 1;
  }
  return null;
}
