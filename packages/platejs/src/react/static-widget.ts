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
import { installWidgetDomHooks } from '../dom/widget-dom';

const stripWs = (s: string) => s.replace(/\s+/g, '');
const STATIC_PORTAL_SEL = `[${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`;
const directStaticPortal = (host: HTMLElement | null | undefined) =>
  host?.querySelector<HTMLElement>(`:scope > ${STATIC_PORTAL_SEL}`) ?? null;
const edgePoint = (m: ElementNode, p: Path, end: boolean): Point =>
  end
    ? findLastLeafPoint(m, p)
    : { offset: 0, path: findFirstLeafPath(m.children, p) };

function collectText(root: Node, out: Text[]): void {
  for (const ch of root.childNodes) {
    if (isTextDOM(ch)) out.push(ch);
    else if (
      ch.nodeType === 1 &&
      !isOutsideContent(ch as HTMLElement) &&
      getAttr(ch as Element, 'data-editor-void') !== 'true'
    ) {
      collectText(ch, out);
    }
  }
}

function getWidgetContent(host: HTMLElement): HTMLElement | null {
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

function isHidden(content: HTMLElement, boundary: HTMLElement, live: boolean) {
  const summary = content.closest('summary');
  const win = live ? content.ownerDocument.defaultView : null;
  const bVis = win?.getComputedStyle(boundary).visibility !== 'hidden';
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
        (bVis && st.visibility === 'hidden') ||
        st.contentVisibility === 'hidden'
      ) {
        return true;
      }
    }
  }
  return false;
}

function mirrorsContent(portal: HTMLElement, content: HTMLElement): boolean {
  if (
    portal.contains(content) ||
    getAttr(content, 'data-widget-static-hidden') !== 'true'
  ) {
    return false;
  }
  const leaves: Text[] = [];
  collectText(content, leaves);
  const pt = stripWs(portal.textContent ?? '');
  if (!pt) return false;
  let cur = 0;
  let ok = false;
  for (const l of leaves) {
    const part = stripWs(l.data);
    if (!part) continue;
    const at = pt.indexOf(part, cur);
    if (at === -1) return false;
    cur = at + part.length;
    ok = true;
  }
  return ok;
}

const isVisMirrored = (
  portal: HTMLElement | null,
  content: HTMLElement | null,
  editable: HTMLElement
) =>
  Boolean(
    portal &&
    content &&
    !isHidden(portal, editable, true) &&
    mirrorsContent(portal, content)
  );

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
  const nextEl = elOf(toDOM(next)?.[0]);
  if (
    !nextEl?.isConnected ||
    !editable.contains(nextEl) ||
    [editable, a, b, elOf(toDOM(cur)?.[0]), nextEl].some(
      (e) => e && win?.getComputedStyle(e).direction === 'rtl'
    )
  ) {
    return false;
  }
  if (!isHidden(nextEl, editable, true)) return true;
  const host = nextEl.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`);
  const portal = directStaticPortal(host);
  return Boolean(
    portal &&
    getAttr(portal, ATTR_CE) !== 'false' &&
    isVisMirrored(portal, host ? getWidgetContent(host) : null, editable)
  );
}

export function isStaticWidgetNodeHidden(
  node: Node,
  editable: HTMLElement
): boolean {
  const host = elOf(node)?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`);
  const portal = directStaticPortal(host);
  const content =
    host && portal && editable.contains(host) ? getWidgetContent(host) : null;
  return Boolean(
    content &&
    isHidden(content, editable, true) &&
    !isVisMirrored(portal, content, editable)
  );
}

export function resolveStaticWidgetTextPoint(
  ownerDomEl: HTMLElement,
  ownerModel: ElementNode,
  ownerPath: Path,
  node: Text,
  offset: number
): Point | null {
  const sp = node.parentElement?.closest<HTMLElement>(STATIC_PORTAL_SEL);
  const content =
    sp && sp.closest(`[${ATTR_WIDGET_KEY}]`) === ownerDomEl
      ? getWidgetContent(ownerDomEl)
      : null;
  if (
    !sp ||
    !content ||
    sp.contains(content) ||
    !mirrorsContent(sp, content) ||
    getAttr(sp, ATTR_CE) === 'false'
  ) {
    return null;
  }
  const nodes: Text[] = [];
  collectText(sp, nodes);
  const idx = nodes.indexOf(node);
  if (idx === -1) return null;

  const leaves: Array<{ readonly path: Path; readonly text: string }> = [];
  const walk = (el: ElementNode, path: Path) => {
    el.children.forEach((ch, i) => {
      if (isTextNode(ch)) leaves.push({ path: [...path, i], text: ch.text });
      else if (isElementNode(ch)) walk(ch, [...path, i]);
    });
  };
  walk(ownerModel, ownerPath);
  if (!leaves.length) return null;

  let stripped = '';
  let nodeStart = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    if (i === idx) nodeStart = stripped.length;
    stripped += stripWs(nodes[i].data);
  }
  const prefix = stripWs(node.data.slice(0, offset)).length;
  const caretPos = nodeStart + prefix;
  let ws = 0;
  if (stripWs(node.data)) {
    while (offset - ws > 0 && /\s/.test(node.data[offset - ws - 1])) ws += 1;
  }

  let cursor = 0;
  let last: (typeof leaves)[number] | null = null;
  for (let li = 0; li < leaves.length; li += 1) {
    const leaf = leaves[li];
    const part = stripWs(leaf.text);
    if (!part) continue;
    const start = stripped.indexOf(part, cursor);
    if (start === -1) return null;
    const end = start + part.length;
    cursor = end;
    last = leaf;
    if (caretPos < start) return { offset: 0, path: leaf.path };
    if (caretPos < end || (caretPos === end && prefix > 0)) {
      let i = 0;
      for (
        let seen = 0;
        i < leaf.text.length && seen < caretPos - start;
        i += 1
      ) {
        if (!/\s/.test(leaf.text[i])) seen += 1;
      }
      if (ws > 0) {
        let rem = ws;
        while (i < leaf.text.length && rem > 0 && /\s/.test(leaf.text[i])) {
          i += 1;
          rem -= 1;
        }
        if (rem > 0 && i === leaf.text.length) {
          let curP = leaf.path;
          let curO = i;
          for (let j = li + 1; j < leaves.length && rem > 0; j += 1) {
            const nx = leaves[j];
            if (!nx.text) continue;
            let k = 0;
            while (k < nx.text.length && rem > 0 && /\s/.test(nx.text[k])) {
              k += 1;
              rem -= 1;
            }
            if (!k) break;
            curP = nx.path;
            curO = k;
            if (k < nx.text.length) break;
          }
          return { offset: curO, path: curP };
        }
      }
      return { offset: clampOffset(i, leaf.text.length), path: leaf.path };
    }
  }
  return last ? { offset: last.text.length, path: last.path } : null;
}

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
    (portal.parentElement !== null &&
      getAttr(portal.parentElement, 'data-editor-void') === 'true')
  ) {
    return false;
  }
  const boundary = liveBoundary ?? portal.parentElement ?? portal;
  const live = Boolean(liveBoundary);
  if (
    isHidden(contentDOM, boundary, live) &&
    (!mirrorsContent(portal, contentDOM) ||
      (live && isHidden(portal, boundary, true)))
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
  const walk = (dom: HTMLElement, m: ElementNode, p: Path): Point | null => {
    if (getAttr(dom, 'data-editor-void') === 'true') {
      return isHidden(dom, editable, true) ? null : edgePoint(m, p, fromEnd);
    }
    if (hasAttr(dom, ATTR_WIDGET_KEY)) {
      const content = getWidgetContent(dom);
      if (
        !content &&
        dom.querySelector('[data-editor-dom-coverage-boundary]')
      ) {
        return null;
      }
      if (content && isHidden(content, editable, true)) {
        return isVisMirrored(directStaticPortal(dom), content, editable)
          ? edgePoint(m, p, fromEnd)
          : null;
      }
    } else if (isHidden(dom, editable, true)) {
      return null;
    }

    let childEls = collectDirectChildElements(getContentContainer(dom), dom);
    if (!childEls.length && hasAttr(dom, ATTR_WIDGET_KEY)) {
      const portal = dom.querySelector<HTMLElement>(
        `:scope > [${ATTR_WIDGET_PORTAL}]`
      );
      if (portal) childEls = collectDirectChildElements(portal, dom);
    }
    let ord = 0;
    const items = m.children.map((child: Descendant, index) => {
      const childDom = isElementNode(child) ? childEls[ord] : undefined;
      if (isElementNode(child)) ord += 1;
      return { child, dom: childDom, index };
    });
    if (fromEnd) items.reverse();
    for (const { child, dom: cd, index } of items) {
      if (isTextNode(child)) {
        return { offset: fromEnd ? child.text.length : 0, path: [...p, index] };
      }
      if (isElementNode(child) && cd) {
        const found = walk(cd, child, [...p, index]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(domEl, model, path);
}

export function syncStaticWidgetNav(
  editable: HTMLElement,
  getBlockEl: (index: number) => HTMLElement | null,
  blockIndex: number,
  step: -1 | 1
): void {
  if (getAttr(editable, ATTR_CE) === 'false') return;
  const syncNested = (block: HTMLElement, skip?: HTMLElement | null) => {
    let marked = false;
    for (const p of block.querySelectorAll<HTMLElement>(STATIC_PORTAL_SEL)) {
      const host = p !== skip ? p.parentElement : null;
      if (
        host &&
        syncStaticPortalEditable(p, getWidgetContent(host), false, editable)
      ) {
        marked = true;
      }
    }
    return marked;
  };
  const cur = getBlockEl(blockIndex);
  if (cur) syncNested(cur);
  for (let i = blockIndex + step; i >= 0; i += step) {
    const block = getBlockEl(i);
    if (!block) break;
    const portal = hasAttr(block, ATTR_WIDGET_KEY)
      ? directStaticPortal(block)
      : null;
    if (
      (portal &&
        syncStaticPortalEditable(
          portal,
          getWidgetContent(block),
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

export const syncReactWidgetContentReadOnly = (
  editable: HTMLElement,
  readOnly: boolean,
  activeHoles?: ReadonlyMap<NodeKey, WidgetHoleInfo>,
  initialMount = false
): void => {
  installWidgetDomHooks();
  syncWidgetContentReadOnly(
    editable,
    readOnly,
    activeHoles,
    initialMount,
    syncStaticPortalEditable
  );
};
