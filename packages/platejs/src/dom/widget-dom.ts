import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type Point,
} from '../core';
import {
  ATTR_CE,
  ATTR_NODE_KEY,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  childIndex,
  elOf,
  findWidgetChild,
  getAttr,
  hasAttr,
  isTextDOM,
  isTextHost,
  isZeroWidth,
  WIDGET_DOM_HOOKS,
} from './dom-tree';
import { firstLeafPoint } from './input-helpers';
import { keepsIOSWidgetContents } from './platform';
import type { EditorDomElement } from './types';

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

const COV_ATTR = 'data-editor-dom-coverage-boundary';
const HIDDEN_SLOT_ATTR = 'data-editor-hidden-slot';

function slot(
  parent: HTMLElement,
  tag: string,
  attr?: string,
  contents = true
) {
  const el = parent.ownerDocument.createElement(tag);
  if (attr) el.setAttribute(attr, 'true');
  if (contents && tag !== 'span') el.style.display = 'contents';
  parent.append(el);
  return el;
}

function createWidgetSlots(
  el: HTMLElement,
  doc: Document,
  hostTag: string,
  specTag: string,
  node: ElementNode,
  kids: readonly Descendant[],
  phrasing: boolean,
  isVoid: boolean,
  bv: boolean,
  ios: boolean,
  tablePart: boolean,
  readOnly: boolean
): readonly [HTMLElement, HTMLElement] {
  const slotTag = phrasing || hostTag === 'pre' ? 'span' : 'div';
  const portal = slot(
    el,
    slotTag,
    ATTR_WIDGET_PORTAL,
    !bv && (!ios || tablePart || keepsIOSWidgetContents(node.type, 'portal'))
  );
  if (isVoid) portal.setAttribute(ATTR_CE, 'false');
  const container = bv
    ? slot(el, 'div', ATTR_WIDGET_CONTENT, false)
    : isVoid || !kids.length
      ? doc.createElement('div')
      : (specTag === 'table' || node.type === 'table') &&
          isElementNode(kids[0]) &&
          /^(?:t(?:r|able-?[Rr]ow|body|head|foot)|colgroup|caption)$/.test(
            kids[0].type
          )
        ? slot(slot(el, 'table'), 'tbody', ATTR_WIDGET_CONTENT)
        : slot(
            el,
            slotTag,
            ATTR_WIDGET_CONTENT,
            !ios || keepsIOSWidgetContents(node.type, 'content')
          );
  if (bv) container.setAttribute('data-editor-spacer', 'true');
  if (readOnly && hasAttr(container, ATTR_WIDGET_CONTENT)) {
    container.setAttribute(ATTR_CE, 'false');
  }
  return [container, portal];
}

function findWidgetParts(el: EditorDomElement) {
  let portalEl: HTMLElement | null = null;
  let contentDOM: HTMLElement | null = null;
  for (const c of el.children as Iterable<HTMLElement>) {
    if (!portalEl && getAttr(c, ATTR_WIDGET_PORTAL) === 'true') portalEl = c;
    contentDOM ??=
      getAttr(c, ATTR_WIDGET_CONTENT) === 'true'
        ? c
        : c.tagName === 'TABLE'
          ? findWidgetChild(c, ATTR_WIDGET_CONTENT)
          : null;
  }
  if (!contentDOM && portalEl) {
    const linked = el.__edWidgetContent;
    if (linked && el.contains(linked)) contentDOM = linked;
    else {
      contentDOM =
        portalEl.querySelector<HTMLElement>(
          `[${ATTR_WIDGET_CONTENT}="true"]`
        ) ?? null;
    }
  }
  return [contentDOM ?? el.__edWidgetContent ?? null, portalEl] as const;
}

export function collectContentDOMChildren(
  contentDOM: HTMLElement
): HTMLElement[] {
  const state = (contentDOM as SlicedContentDOM).__edSliceState;
  const children = Array.from(contentDOM.children) as HTMLElement[];
  return state ? [...new Set([...state.ordered, ...children])] : children;
}

const holeChildren = (el: HTMLElement): Iterable<Element> =>
  (el as SlicedContentDOM).__edSliceState
    ? collectContentDOMChildren(el)
    : el.children;

const domKey = (el: Element) =>
  getAttr(el, ATTR_NODE_KEY) ??
  getAttr(el, 'data-node-key') ??
  getAttr(el, ATTR_WIDGET_KEY);

const isSelfHostKey = (el: HTMLElement, hostEl?: HTMLElement): boolean => {
  const hostKey = hostEl && domKey(hostEl);
  return Boolean(hostKey && domKey(el) === hostKey);
};

function isReparentedCell(el: HTMLElement): boolean {
  const lp = (el as { readonly __edLogicalParent?: HTMLElement | null })
    .__edLogicalParent;
  return Boolean(lp && !lp.contains(el));
}

const stringHost = (el: Element) =>
  el.querySelector<HTMLElement>(
    '[data-editor-string="true"],[data-editor-zero-width]'
  );

function resolveInlineVoidEscape(
  finalContainer: HTMLElement
): readonly [Node, number] | null {
  if (!hasAttr(finalContainer, ATTR_WIDGET_CONTENT)) return null;
  const vh = finalContainer.closest<HTMLElement>('[data-editor-void="true"]');
  if (
    !vh?.parentNode ||
    !(hasAttr(vh, 'data-editor-inline') || finalContainer.tagName === 'SPAN')
  ) {
    return null;
  }
  const next = vh.nextSibling;
  if (isTextDOM(next)) return [next, 0];
  const s =
    next?.nodeType === 1 && isTextHost(next as Element)
      ? stringHost(next as Element)
      : null;
  if (s && isTextDOM(s.firstChild)) {
    return [s.firstChild, isZeroWidth(s) ? 1 : 0];
  }
  return [vh.parentNode, childIndex(vh.parentNode, vh) + 1];
}

function resolveCoveragePoint(
  editable: HTMLElement,
  node: Node,
  chain: (
    startEl: HTMLElement | null
  ) => { domEl: HTMLElement; model: ElementNode; path: number[] } | null
): Point | null {
  const boundary = elOf(node)?.closest<HTMLElement>(`[${COV_ATTR}]`);
  if (!boundary || !editable.contains(boundary)) return null;
  const edge = getAttr(boundary, 'data-editor-dom-coverage-edge');
  const owner = chain(
    edge === 'owner'
      ? boundary
      : edge === 'anchor'
        ? boundary.querySelector<HTMLElement>(`[${HIDDEN_SLOT_ATTR}="true"]`)
        : null
  );
  return owner ? firstLeafPoint(owner.model.children, owner.path) : null;
}

function openWidgetPatch(
  el: HTMLElement,
  shell: HTMLElement,
  content: HTMLElement,
  target: HTMLElement,
  widget: boolean,
  wrapped: boolean,
  syncAttrFn: (e: Element, k: string, v: string | null) => void,
  patchAttrsFn: (e: HTMLElement, n: HTMLElement) => void,
  openTarget: () => any
) {
  if (
    widget &&
    ((el.firstElementChild &&
      hasAttr(el.firstElementChild, 'data-widget-static')) ||
      (target === el && content !== shell && shell.contains(content)))
  ) {
    return undefined;
  }
  if (wrapped) {
    for (
      let f: HTMLElement | null = content, t: HTMLElement | null = target;
      f !== shell || t !== el;
      f = f.parentElement, t = t.parentElement
    ) {
      if (!f || !t || f === shell || t === el || f.tagName !== t.tagName) {
        return undefined;
      }
      for (const { name, value } of f.attributes) syncAttrFn(t, name, value);
    }
  }
  patchAttrsFn(el, shell);
  return widget && !shell.contains(content)
    ? { finish() {}, place() {}, take: () => undefined }
    : openTarget();
}

function resolveDomChain(
  blockEl: HTMLElement,
  blockNode: ElementNode,
  blockIdx: number,
  startEl: HTMLElement,
  isElOrWidgetDom: (el: Element) => boolean,
  elemIdx: (children: readonly Descendant[], ord: number) => number,
  getContentContainer: (el: HTMLElement) => HTMLElement,
  collectDirectChildElements: (
    container: HTMLElement,
    hostEl?: HTMLElement
  ) => HTMLElement[]
) {
  const stack: HTMLElement[] = [];
  const bc = getContentContainer(blockEl);
  const stop = bc !== blockEl && !hasAttr(bc, ATTR_WIDGET_CONTENT) ? bc : null;
  for (
    let cur: HTMLElement | null = startEl;
    cur && cur !== blockEl && cur !== stop;
  ) {
    const lp: HTMLElement | null | undefined = (
      cur as { readonly __edLogicalParent?: HTMLElement | null }
    ).__edLogicalParent;
    if (lp) {
      cur = lp.contains(cur) ? lp : cur.parentElement;
      continue;
    }
    if (
      getAttr(cur, ATTR_WIDGET_CONTENT) !== 'true' &&
      !hasAttr(cur, 'data-editor-content-slice') &&
      getAttr(cur, ATTR_WIDGET_PORTAL) !== 'true' &&
      isElOrWidgetDom(cur) &&
      !isSelfHostKey(cur, blockEl) &&
      !/^T(?:BODY|FOOT|HEAD)$/.test(cur.tagName)
    ) {
      const enc: HTMLElement | null | undefined =
        cur.parentElement?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`);
      if (
        !(
          enc &&
          enc !== cur &&
          blockEl.contains(enc) &&
          (isSelfHostKey(cur, enc) || /^T(?:BODY|FOOT|HEAD)$/.test(cur.tagName))
        )
      ) {
        stack.push(cur);
      }
    }
    cur = cur.parentElement;
  }
  let m: ElementNode = blockNode;
  let d: HTMLElement = blockEl;
  const path = [blockIdx];
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const t = stack[i];
    let ord = collectDirectChildElements(getContentContainer(d), d).indexOf(t);
    if (ord < 0) {
      const portal = findWidgetChild(d, ATTR_WIDGET_PORTAL);
      if (portal) ord = collectDirectChildElements(portal, d).indexOf(t);
    }
    const ci = elemIdx(m.children, ord);
    if (ci < 0) return null;
    path.push(ci);
    m = m.children[ci] as ElementNode;
    d = t;
  }
  return { domEl: d, model: m, path };
}

export function installWidgetDomHooks(): void {
  if (WIDGET_DOM_HOOKS.findWidgetParts) return;
  WIDGET_DOM_HOOKS.createWidgetSlots = createWidgetSlots;
  WIDGET_DOM_HOOKS.findWidgetParts = findWidgetParts;
  WIDGET_DOM_HOOKS.holeChildren = holeChildren;
  WIDGET_DOM_HOOKS.isReparentedCell = isReparentedCell;
  WIDGET_DOM_HOOKS.isSelfHostKey = isSelfHostKey;
  WIDGET_DOM_HOOKS.openWidgetPatch = openWidgetPatch;
  WIDGET_DOM_HOOKS.resolveCoveragePoint = resolveCoveragePoint;
  WIDGET_DOM_HOOKS.resolveDomChain = resolveDomChain;
  WIDGET_DOM_HOOKS.resolveInlineVoidEscape = resolveInlineVoidEscape;
}
