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

function collectAllTextNodes(root: Node, out: Text[]): void {
  for (const child of root.childNodes) {
    if (isTextDOM(child)) out.push(child);
    else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (
        isOutsideContent(el) ||
        el.getAttribute('data-editor-void') === 'true'
      ) {
        continue;
      }
      collectAllTextNodes(el, out);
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

/**
 * Checks whether `content` is hidden within `boundary`.
 * When `live` is false (mount-time), inspects static DOM state only (zero style/layout reads).
 * When `live` is true (on-demand navigation/caret checks), evaluates computed CSS and counts
 * `visibility: hidden` only when `boundary` itself is visible, without layout rect reads.
 */
function isHiddenContentNode(
  content: HTMLElement,
  boundary: HTMLElement,
  live: boolean
): boolean {
  const summary = content.closest('summary');
  const win = live ? content.ownerDocument.defaultView : null;
  const boundaryVisible = win
    ? win.getComputedStyle(boundary).visibility !== 'hidden'
    : false;
  for (
    let c: HTMLElement | null = content;
    c && c !== boundary;
    c = c.parentElement
  ) {
    if (
      c.hidden ||
      c.style.display === 'none' ||
      c.getAttribute('data-widget-static-hidden') === 'true' ||
      (c.tagName === 'DETAILS' &&
        !c.hasAttribute('open') &&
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

/**
 * Returns true when an unhydrated static portal visibly mirrors every non-empty
 * text leaf of the hidden content slot in order, ignoring formatting whitespace.
 */
function staticPortalMirrorsContent(
  portal: HTMLElement,
  content: HTMLElement
): boolean {
  if (
    portal.contains(content) ||
    content.getAttribute('data-widget-static-hidden') !== 'true'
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
        e?.hasAttribute('data-widget-key') &&
        e.firstElementChild?.hasAttribute('data-widget-static')
    )
  ) {
    return false;
  }
  const win = editable.ownerDocument.defaultView;
  const domEl = (pt: Point) => {
    const n = toDOM(pt)?.[0];
    return n ? (n.nodeType === 1 ? (n as HTMLElement) : n.parentElement) : null;
  };
  const curEl = domEl(cur);
  const nextEl = domEl(next);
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
  const portal = host?.querySelector<HTMLElement>(
    `:scope > [${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
  );
  const content = host ? getWidgetContentEl(host) : null;
  return Boolean(
    portal &&
    content &&
    portal.getAttribute(ATTR_CE) !== 'false' &&
    !isHiddenContentNode(portal, editable, true) &&
    staticPortalMirrorsContent(portal, content)
  );
}

/** Returns true when `node` lies inside an unhydrated static widget whose live content slot is hidden and unmirrored. */
export function isStaticWidgetNodeHidden(
  node: Node,
  editable: HTMLElement
): boolean {
  const host = (
    node.nodeType === 1 ? (node as HTMLElement) : node.parentElement
  )?.closest<HTMLElement>(`[${ATTR_WIDGET_KEY}]`);
  const portal = host?.querySelector<HTMLElement>(
    `:scope > [${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
  );
  if (!host || !portal || !editable.contains(host)) return false;
  const content = getWidgetContentEl(host);
  return Boolean(
    content &&
    isHiddenContentNode(content, editable, true) &&
    (!staticPortalMirrorsContent(portal, content) ||
      isHiddenContentNode(portal, editable, true))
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
  const sp = node.parentElement?.closest<HTMLElement>(
    `[${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
  );
  if (!sp || sp.closest(`[${ATTR_WIDGET_KEY}]`) !== ownerDomEl) return null;
  const content = getWidgetContentEl(ownerDomEl);
  if (
    !content ||
    sp.contains(content) ||
    !staticPortalMirrorsContent(sp, content) ||
    sp.getAttribute(ATTR_CE) === 'false'
  ) {
    return null;
  }
  const nodes: Text[] = [];
  collectAllTextNodes(sp, nodes);
  const idx = nodes.indexOf(node);
  if (idx === -1) return null;

  const leaves: Array<{ readonly path: Path; readonly text: string }> = [];
  const walkModel = (el: ElementNode, path: Path) => {
    for (let i = 0; i < el.children.length; i += 1) {
      const ch = el.children[i];
      if (isTextNode(ch)) leaves.push({ path: [...path, i], text: ch.text });
      else if (isElementNode(ch)) walkModel(ch, [...path, i]);
    }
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
  if (stripWs(node.data).length > 0) {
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
      let seen = 0;
      let i = 0;
      const target = caretPos - start;
      while (i < leaf.text.length && seen < target) {
        if (!/\s/.test(leaf.text[i])) seen += 1;
        i += 1;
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
            if (k === 0) break;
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

/**
 * Marks an unhydrated static portal non-editable when its live content slot is hidden
 * and unmirrored. Mount calls omit `liveBoundary` (zero style/layout reads); on-demand
 * arrow navigation passes `editable` to evaluate stylesheet rules and clear stale marks.
 */
export function syncStaticPortalEditable(
  portal: HTMLElement,
  contentDOM: HTMLElement | null,
  readOnly: boolean,
  liveBoundary?: HTMLElement
): boolean {
  if (
    readOnly ||
    !contentDOM ||
    portal.getAttribute('data-widget-static') !== 'true' ||
    portal.parentElement?.getAttribute('data-editor-void') === 'true'
  ) {
    return false;
  }
  const boundary = liveBoundary ?? portal.parentElement ?? portal;
  const live = Boolean(liveBoundary);
  const hidden =
    isHiddenContentNode(contentDOM, boundary, live) &&
    (!staticPortalMirrorsContent(portal, contentDOM) ||
      (live && isHiddenContentNode(portal, boundary, true)));
  if (hidden) {
    portal.setAttribute(ATTR_CE, 'false');
    portal.setAttribute('data-widget-static-ce', 'true');
    return true;
  }
  if (portal.getAttribute('data-widget-static-ce') === 'true') {
    portal.removeAttribute(ATTR_CE);
    portal.removeAttribute('data-widget-static-ce');
  }
  return false;
}

/**
 * Finds the first (or last) visible model leaf inside a widget host or a block containing
 * nested widgets, skipping hidden descendant widgets/elements so chrome/title fallbacks
 * never place the caret inside collapsed content.
 */
export function resolveVisibleStaticPoint(
  editable: HTMLElement,
  domEl: HTMLElement,
  model: ElementNode,
  path: Path,
  fromEnd = false
): Point | null | undefined {
  if (
    !domEl.hasAttribute(ATTR_WIDGET_KEY) &&
    !domEl.querySelector(`[${ATTR_WIDGET_KEY}]`)
  ) {
    return undefined;
  }
  const walk = (
    curDom: HTMLElement,
    curModel: ElementNode,
    curPath: Path
  ): Point | null => {
    if (curDom.getAttribute('data-editor-void') === 'true') {
      if (isHiddenContentNode(curDom, editable, true)) return null;
      return fromEnd
        ? findLastLeafPoint(curModel, curPath)
        : { offset: 0, path: findFirstLeafPath(curModel.children, curPath) };
    }
    if (curDom.hasAttribute(ATTR_WIDGET_KEY)) {
      const content = getWidgetContentEl(curDom);
      if (
        !content &&
        curDom.querySelector('[data-editor-dom-coverage-boundary]')
      ) {
        return null;
      }
      if (content && isHiddenContentNode(content, editable, true)) {
        const portal = curDom.querySelector<HTMLElement>(
          `:scope > [${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
        );
        if (
          portal &&
          !isHiddenContentNode(portal, editable, true) &&
          staticPortalMirrorsContent(portal, content)
        ) {
          return fromEnd
            ? findLastLeafPoint(curModel, curPath)
            : {
                offset: 0,
                path: findFirstLeafPath(curModel.children, curPath),
              };
        }
        return null;
      }
    } else if (isHiddenContentNode(curDom, editable, true)) {
      return null;
    }

    const contentRoot = getContentContainer(curDom);
    let childEls = collectDirectChildElements(contentRoot, curDom);
    if (!childEls.length && curDom.hasAttribute(ATTR_WIDGET_KEY)) {
      const portal = curDom.querySelector<HTMLElement>(
        `:scope > [${ATTR_WIDGET_PORTAL}]`
      );
      if (portal) childEls = collectDirectChildElements(portal, curDom);
    }

    let elemOrd = 0;
    const items: Array<{
      readonly child: Descendant;
      readonly dom?: HTMLElement;
      readonly index: number;
    }> = [];
    for (let i = 0; i < curModel.children.length; i += 1) {
      const child = curModel.children[i];
      if (isElementNode(child)) {
        items.push({ child, dom: childEls[elemOrd], index: i });
        elemOrd += 1;
      } else {
        items.push({ child, index: i });
      }
    }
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

/**
 * Lazily syncs `contenteditable="false"` on adjacent unhydrated static portals approached
 * by arrow navigation so stylesheet-hidden bodies are skipped on the first press and
 * revealed blocks become editable again without mount-time style reads.
 */
export function syncStaticWidgetNav(
  editable: HTMLElement,
  getBlockEl: (index: number) => HTMLElement | null,
  blockIndex: number,
  step: -1 | 1
): void {
  if (editable.getAttribute(ATTR_CE) === 'false') return;
  const syncNested = (
    block: HTMLElement,
    skipPortal?: HTMLElement | null
  ): boolean => {
    if (!block.firstElementChild) return false;
    let marked = false;
    for (const portal of block.querySelectorAll<HTMLElement>(
      `[${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
    )) {
      if (portal === skipPortal) continue;
      const host = portal.parentElement;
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
    return marked;
  };
  const cur = getBlockEl(blockIndex);
  if (cur) syncNested(cur);
  for (let idx = blockIndex + step; idx >= 0; idx += step) {
    const block = getBlockEl(idx);
    if (!block) break;
    const portal = block.hasAttribute(ATTR_WIDGET_KEY)
      ? block.querySelector<HTMLElement>(
          `:scope > [${ATTR_WIDGET_PORTAL}="true"][data-widget-static="true"]`
        )
      : null;
    if (
      portal &&
      syncStaticPortalEditable(
        portal,
        getWidgetContentEl(block),
        false,
        editable
      )
    ) {
      continue;
    }
    if (syncNested(block, portal)) continue;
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
