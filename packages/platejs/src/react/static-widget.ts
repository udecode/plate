import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
} from '../core';
import {
  ATTR_CE,
  ATTR_WIDGET_CONTENT,
  ATTR_WIDGET_KEY,
  ATTR_WIDGET_PORTAL,
  clampOffset,
  elOf,
  getAttr,
  hasAttr,
  isOutsideContent,
  isTextDOM,
} from '../dom/dom-tree';
import { syncWidgetContentReadOnly } from '../dom/editing-host';
import { findFirstLeafPath, findLastLeafPoint } from '../dom/input-helpers';
import {
  collectDirectChildElements,
  getContentContainer,
} from '../dom/reconciler';
import type { WidgetHoleInfo } from '../dom/types';

const stripWs = (s: string) => s.replace(/\s+/g, '');
const STATIC_PORTAL_SEL = `[${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`;
const directStaticPortal = (host: HTMLElement | null | undefined) =>
  host?.querySelector<HTMLElement>(`:scope > ${STATIC_PORTAL_SEL}`) ?? null;
const edgeLeafPoint = (
  model: ElementNode,
  path: Path,
  fromEnd: boolean
): Point =>
  fromEnd
    ? findLastLeafPoint(model, path)
    : { offset: 0, path: findFirstLeafPath(model.children, path) };

function collectAllTextNodes(root: Node, out: Text[]): void {
  for (const child of root.childNodes) {
    if (isTextDOM(child)) out.push(child);
    else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (!isOutsideContent(el) && getAttr(el, 'data-editor-void') !== 'true') {
        collectAllTextNodes(el, out);
      }
    }
  }
}

function getWidgetContentEl(host: HTMLElement): HTMLElement | null {
  const linked = (host as { readonly __edWidgetContent?: HTMLElement | null })
    .__edWidgetContent;
  if (linked && host.contains(linked)) return linked;
  for (const ch of host.querySelectorAll<HTMLElement>(
    `[${ATTR_WIDGET_CONTENT}="true"]`
  )) {
    if (ch.closest(`[${ATTR_WIDGET_KEY}]`) === host) return ch;
  }
  return null;
}

function isHiddenContentNode(
  content: HTMLElement,
  boundary: HTMLElement,
  live: boolean
): boolean {
  const summary = content.closest('summary');
  const win = live ? content.ownerDocument.defaultView : null;
  const boundaryVisible =
    win?.getComputedStyle(boundary).visibility !== 'hidden';
  for (
    let c: HTMLElement | null = content;
    c && c !== boundary;
    c = c.parentElement
  ) {
    if (
      c.hidden ||
      c.style.display === 'none' ||
      getAttr(c, 'data-widget-static-hidden') === 'true' ||
      (c.tagName === 'DETAILS' &&
        !hasAttr(c, 'open') &&
        !(summary && c.contains(summary)))
    ) {
      return true;
    }
    if (win) {
      const st = win.getComputedStyle(c);
      if (
        st.display === 'none' ||
        (boundaryVisible && st.visibility === 'hidden') ||
        st.contentVisibility === 'hidden'
      ) {
        return true;
      }
    }
  }
  return false;
}

function staticPortalMirrorsContent(
  portal: HTMLElement,
  content: HTMLElement
): boolean {
  if (
    portal.contains(content) ||
    getAttr(content, 'data-widget-static-hidden') !== 'true'
  ) {
    return false;
  }
  const leaves: Text[] = [];
  collectAllTextNodes(content, leaves);
  const portalText = stripWs(portal.textContent ?? '');
  if (!portalText) return false;
  let cursor = 0;
  let matched = false;
  for (const leaf of leaves) {
    const part = stripWs(leaf.data);
    if (!part) continue;
    const at = portalText.indexOf(part, cursor);
    if (at === -1) return false;
    cursor = at + part.length;
    matched = true;
  }
  return matched;
}

const isVisibleMirroredPortal = (
  portal: HTMLElement | null,
  content: HTMLElement | null,
  editable: HTMLElement
) =>
  Boolean(
    portal &&
    content &&
    !isHiddenContentNode(portal, editable, true) &&
    staticPortalMirrorsContent(portal, content)
  );

/** Returns true when horizontal block crossing into/out of an unhydrated static widget is safe and visible. */
export function canCrossStaticWidget(
  editable: HTMLElement,
  getBlockEl: (index: number) => HTMLElement | null,
  toDOM: (point: Point) => readonly [Node, number] | null,
  cur: Point,
  next: Point
): boolean {
  const a = getBlockEl(cur.path[0]);
  const b = getBlockEl(next.path[0]);
  if (
    ![a, b].some(
      (e) =>
        e &&
        hasAttr(e, ATTR_WIDGET_KEY) &&
        e.firstElementChild?.hasAttribute('data-widget-static')
    )
  ) {
    return false;
  }
  const win = editable.ownerDocument.defaultView;
  const curEl = elOf(toDOM(cur)?.[0]);
  const nextEl = elOf(toDOM(next)?.[0]);
  if (
    !nextEl?.isConnected ||
    !editable.contains(nextEl) ||
    [editable, a, b, curEl, nextEl].some(
      (e) => e && win?.getComputedStyle(e).direction === 'rtl'
    )
  ) {
    return false;
  }
  if (!isHiddenContentNode(nextEl, editable, true)) return true;
  const host = nextEl.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`);
  const portal = directStaticPortal(host);
  return Boolean(
    portal &&
    getAttr(portal, ATTR_CE) !== 'false' &&
    isVisibleMirroredPortal(
      portal,
      host ? getWidgetContentEl(host) : null,
      editable
    )
  );
}

/** Returns true when `node` lies inside an unhydrated static widget whose live content slot is hidden and unmirrored. */
export function isStaticWidgetNodeHidden(
  node: Node,
  editable: HTMLElement
): boolean {
  const host = elOf(node)?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`);
  const portal = directStaticPortal(host);
  if (!host || !portal || !editable.contains(host)) return false;
  const content = getWidgetContentEl(host);
  return Boolean(
    content &&
    isHiddenContentNode(content, editable, true) &&
    !isVisibleMirroredPortal(portal, content, editable)
  );
}

/** Maps a DOM text node inside a mirroring unhydrated static portal back to its model leaf point. */
export function resolveStaticWidgetTextPoint(
  ownerDomEl: HTMLElement,
  ownerModel: ElementNode,
  ownerPath: Path,
  node: Text,
  offset: number
): Point | null {
  const sp = node.parentElement?.closest<HTMLElement>(STATIC_PORTAL_SEL);
  if (!sp || sp.closest(`[${ATTR_WIDGET_KEY}]`) !== ownerDomEl) return null;
  const content = getWidgetContentEl(ownerDomEl);
  if (
    !content ||
    sp.contains(content) ||
    !staticPortalMirrorsContent(sp, content) ||
    getAttr(sp, ATTR_CE) === 'false'
  ) {
    return null;
  }
  const nodes: Text[] = [];
  collectAllTextNodes(sp, nodes);
  const idx = nodes.indexOf(node);
  if (idx === -1) return null;

  const leaves: Array<{ readonly path: Path; readonly text: string }> = [];
  const walkModel = (el: ElementNode, path: Path) => {
    el.children.forEach((ch, i) => {
      if (isTextNode(ch)) leaves.push({ path: [...path, i], text: ch.text });
      else if (isElementNode(ch)) walkModel(ch, [...path, i]);
    });
  };
  walkModel(ownerModel, ownerPath);
  if (!leaves.length) return null;

  let portalStripped = '';
  let nodeStart = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    if (i === idx) nodeStart = portalStripped.length;
    portalStripped += stripWs(nodes[i].data);
  }
  const prefixNonWs = stripWs(node.data.slice(0, offset)).length;
  const caretPos = nodeStart + prefixNonWs;
  let trailingWs = 0;
  if (stripWs(node.data)) {
    while (
      offset - trailingWs > 0 &&
      /\s/.test(node.data[offset - trailingWs - 1])
    ) {
      trailingWs += 1;
    }
  }

  let cursor = 0;
  let lastLeaf: (typeof leaves)[number] | null = null;
  for (let li = 0; li < leaves.length; li += 1) {
    const leaf = leaves[li];
    const part = stripWs(leaf.text);
    if (!part) continue;
    const start = portalStripped.indexOf(part, cursor);
    if (start === -1) return null;
    const end = start + part.length;
    cursor = end;
    lastLeaf = leaf;
    if (caretPos < start) return { offset: 0, path: leaf.path };
    if (caretPos < end || (caretPos === end && prefixNonWs > 0)) {
      let i = 0;
      for (
        let seen = 0;
        i < leaf.text.length && seen < caretPos - start;
        i += 1
      ) {
        if (!/\s/.test(leaf.text[i])) seen += 1;
      }
      if (trailingWs > 0) {
        let rem = trailingWs;
        while (i < leaf.text.length && rem > 0 && /\s/.test(leaf.text[i])) {
          i += 1;
          rem -= 1;
        }
        if (rem > 0 && i === leaf.text.length) {
          let curPath = leaf.path;
          let curOff = i;
          for (let j = li + 1; j < leaves.length && rem > 0; j += 1) {
            const next = leaves[j];
            if (!next.text) continue;
            let k = 0;
            while (k < next.text.length && rem > 0 && /\s/.test(next.text[k])) {
              k += 1;
              rem -= 1;
            }
            if (!k) break;
            curPath = next.path;
            curOff = k;
            if (k < next.text.length) break;
          }
          return { offset: curOff, path: curPath };
        }
      }
      return { offset: clampOffset(i, leaf.text.length), path: leaf.path };
    }
  }
  return lastLeaf
    ? { offset: lastLeaf.text.length, path: lastLeaf.path }
    : null;
}

/** Marks an unhydrated static portal non-editable when its live content slot is hidden and unmirrored. */
export function syncStaticPortalEditable(
  portal: HTMLElement,
  contentDOM: HTMLElement | null,
  readOnly: boolean,
  liveBoundary?: HTMLElement
): boolean {
  if (
    readOnly ||
    !contentDOM ||
    getAttr(portal, 'data-widget-static') !== 'true' ||
    (portal.parentElement &&
      getAttr(portal.parentElement, 'data-editor-void') === 'true')
  ) {
    return false;
  }
  const boundary = liveBoundary ?? portal.parentElement ?? portal;
  const live = Boolean(liveBoundary);
  if (
    isHiddenContentNode(contentDOM, boundary, live) &&
    (!staticPortalMirrorsContent(portal, contentDOM) ||
      (live && isHiddenContentNode(portal, boundary, true)))
  ) {
    portal.setAttribute(ATTR_CE, 'false');
    portal.setAttribute('data-widget-static-ce', 'true');
    return true;
  }
  if (getAttr(portal, 'data-widget-static-ce') === 'true') {
    portal.removeAttribute(ATTR_CE);
    portal.removeAttribute('data-widget-static-ce');
  }
  return false;
}

/** Finds the first or last visible model leaf inside a widget host, skipping hidden descendant widgets. */
export function resolveVisibleStaticPoint(
  editable: HTMLElement,
  domEl: HTMLElement,
  model: ElementNode,
  path: Path,
  fromEnd = false
): Point | null | undefined {
  if (
    !hasAttr(domEl, ATTR_WIDGET_KEY) &&
    !domEl.querySelector(`[${ATTR_WIDGET_KEY}]`)
  ) {
    return undefined;
  }
  const walk = (
    curDom: HTMLElement,
    curModel: ElementNode,
    curPath: Path
  ): Point | null => {
    if (getAttr(curDom, 'data-editor-void') === 'true') {
      return isHiddenContentNode(curDom, editable, true)
        ? null
        : edgeLeafPoint(curModel, curPath, fromEnd);
    }
    if (hasAttr(curDom, ATTR_WIDGET_KEY)) {
      const content = getWidgetContentEl(curDom);
      if (
        !content &&
        curDom.querySelector('[data-editor-dom-coverage-boundary]')
      ) {
        return null;
      }
      if (content && isHiddenContentNode(content, editable, true)) {
        return isVisibleMirroredPortal(
          directStaticPortal(curDom),
          content,
          editable
        )
          ? edgeLeafPoint(curModel, curPath, fromEnd)
          : null;
      }
    } else if (isHiddenContentNode(curDom, editable, true)) {
      return null;
    }

    let childEls = collectDirectChildElements(
      getContentContainer(curDom),
      curDom
    );
    if (!childEls.length && hasAttr(curDom, ATTR_WIDGET_KEY)) {
      const portal = curDom.querySelector<HTMLElement>(
        `:scope > [${ATTR_WIDGET_PORTAL}]`
      );
      if (portal) childEls = collectDirectChildElements(portal, curDom);
    }
    let elemOrd = 0;
    const items = curModel.children.map((child: Descendant, index) => {
      const dom = isElementNode(child) ? childEls[elemOrd] : undefined;
      if (isElementNode(child)) elemOrd += 1;
      return { child, dom, index };
    });
    if (fromEnd) items.reverse();
    for (const { child, dom, index } of items) {
      if (isTextNode(child)) {
        return {
          offset: fromEnd ? child.text.length : 0,
          path: [...curPath, index],
        };
      }
      if (isElementNode(child) && dom) {
        const found = walk(dom, child, [...curPath, index]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(domEl, model, path);
}

/** Lazily syncs `contenteditable="false"` on adjacent unhydrated static portals approached by arrow navigation. */
export function syncStaticWidgetNav(
  editable: HTMLElement,
  getBlockEl: (index: number) => HTMLElement | null,
  blockIndex: number,
  step: -1 | 1
): void {
  if (getAttr(editable, ATTR_CE) === 'false') return;
  const syncNested = (block: HTMLElement, skip?: HTMLElement | null) => {
    let marked = false;
    if (block.firstElementChild) {
      for (const portal of block.querySelectorAll<HTMLElement>(
        STATIC_PORTAL_SEL
      )) {
        const host = portal !== skip ? portal.parentElement : null;
        if (
          host &&
          syncStaticPortalEditable(
            portal,
            getWidgetContentEl(host),
            false,
            editable
          )
        ) {
          marked = true;
        }
      }
    }
    return marked;
  };
  const cur = getBlockEl(blockIndex);
  if (cur) syncNested(cur);
  for (let idx = blockIndex + step; idx >= 0; idx += step) {
    const block = getBlockEl(idx);
    if (!block) break;
    const portal = hasAttr(block, ATTR_WIDGET_KEY)
      ? directStaticPortal(block)
      : null;
    if (
      (portal &&
        syncStaticPortalEditable(
          portal,
          getWidgetContentEl(block),
          false,
          editable
        )) ||
      syncNested(block, portal)
    ) {
      continue;
    }
    break;
  }
}

/** Synchronizes `contenteditable`, chrome inversion, and static portal guards for React widget hosts. */
export function syncReactWidgetContentReadOnly(
  editable: HTMLElement,
  readOnly: boolean,
  activeHoles?: ReadonlyMap<NodeKey, WidgetHoleInfo>,
  initialMount = false
): void {
  syncWidgetContentReadOnly(
    editable,
    readOnly,
    activeHoles,
    initialMount,
    syncStaticPortalEditable
  );
}
