import {
  type Editor,
  type Point,
  resolveDOMNode,
  resolveDOMPoint,
} from '../../../core';
import {
  clampOffset,
  collectTextNodesInSubtree,
  elOf,
  isElDom,
} from '../../../dom/dom-tree';
import {
  createViewportRect,
  cutViewportRect,
  cutViewportRects,
  getOwnerWindow,
  isHTMLElementNode,
  readElementBoundingRect,
  readElementClipRect,
  toViewportRect,
  unionViewportRects,
  viewportRectEqual,
  viewportRectListEqual,
} from '../../../dom/geometry';
import { collapsedRangeRect } from '../../../dom/selection-writes';
import type { SyncRemoteCursor } from '../../../sync';

/** Viewport rectangle coordinates for collaborative cursor and range overlays. */
export interface SyncViewportRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

/** Bounding rectangle, focus caret, and line boxes for a remote selection range. */
export interface SyncRangeRects {
  readonly boundingRect: SyncViewportRect;
  readonly focusRect: SyncViewportRect | null;
  readonly rects: readonly SyncViewportRect[];
}

/** Remote selection rectangles paired with container clip bounds and visible subset. */
export interface SyncRangeGeometry extends SyncRangeRects {
  readonly clipRect: SyncViewportRect | null;
  readonly visible: SyncRangeRects | null;
}

function findDomElementAtPath(
  rootEl: HTMLElement,
  path: readonly number[],
  editor?: Editor | null
): HTMLElement | null {
  const win = getOwnerWindow(rootEl);
  const resolved = editor ? resolveDOMNode(editor, path) : undefined;
  if (isHTMLElementNode(resolved, win)) return resolved;

  let current: HTMLElement = rootEl;
  for (const idx of path) {
    let seen = 0;
    let found: HTMLElement | null = null;
    for (const child of Array.from(current.children)) {
      if (!isHTMLElementNode(child, win)) continue;
      if (child.hasAttribute('data-widget-portal')) continue;
      if (isElDom(child)) {
        if (seen === idx) {
          found = child;
          break;
        }
        seen += 1;
      }
    }
    if (!found) {
      const fallback = current.children[idx];
      if (isHTMLElementNode(fallback, win)) found = fallback;
      else return current === rootEl ? null : current;
    }
    current = found;
  }
  return current === rootEl ? null : current;
}

function resolveDomPoint(
  rootEl: HTMLElement,
  point: Point,
  editor?: Editor | null
): { readonly node: Node; readonly offset: number } | null {
  const raw = (editor ? resolveDOMPoint(editor, point) : undefined) as
    | readonly [Node, number]
    | { readonly node: Node; readonly offset: number }
    | null
    | undefined;
  if (raw) {
    let node: Node | null = null;
    let offset = 0;
    if (Array.isArray(raw) && raw.length >= 2) {
      [node, offset] = raw;
    } else if (typeof raw === 'object' && 'node' in raw && 'offset' in raw) {
      ({ node, offset } = raw);
    }
    if (node && rootEl.contains(node)) {
      const maxOffset =
        node.nodeType === 3
          ? (node as Text).data.length
          : node.childNodes.length;
      return { node, offset: clampOffset(offset, maxOffset) };
    }
  }

  const blockPath =
    point.path.length > 1 ? point.path.slice(0, -1) : point.path;
  const leafIndex = point.path.length > 1 ? (point.path.at(-1) ?? 0) : 0;
  const blockEl = findDomElementAtPath(rootEl, blockPath, editor);
  if (!blockEl) return null;

  const textNodes: Text[] = [];
  collectTextNodesInSubtree(blockEl, textNodes);
  const textNode = textNodes[leafIndex] ?? textNodes[0];
  if (textNode) {
    return {
      node: textNode,
      offset: clampOffset(point.offset, textNode.data.length),
    };
  }
  return {
    node: blockEl,
    offset: clampOffset(point.offset, blockEl.childNodes.length),
  };
}

function measureCaretRectAtPoint(
  doc: Document,
  rootEl: HTMLElement,
  point: Point,
  editor?: Editor | null
): SyncViewportRect | null {
  const resolved = resolveDomPoint(rootEl, point, editor);
  if (!resolved) return null;

  const first =
    typeof doc.createRange === 'function'
      ? collapsedRangeRect(doc, resolved.node, resolved.offset)
      : null;
  if (first) {
    return createViewportRect(
      first.left,
      first.top,
      first.left + Math.max(2, first.width),
      first.top + Math.max(1, first.height)
    );
  }

  const hostEl = elOf(resolved.node);
  if (hostEl && typeof hostEl.getBoundingClientRect === 'function') {
    const r = readElementBoundingRect(hostEl);
    if (r.height > 0 || r.width > 0 || r.top !== 0 || r.left !== 0) {
      return createViewportRect(
        r.left,
        r.top,
        r.left + 2,
        r.top + Math.max(1, r.height || 18)
      );
    }
  }
  return null;
}

function syncRangeRectsEqual(
  a: SyncRangeRects | null,
  b: SyncRangeRects | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    viewportRectEqual(a.boundingRect, b.boundingRect) &&
    viewportRectEqual(a.focusRect, b.focusRect) &&
    viewportRectListEqual(a.rects, b.rects)
  );
}

export function syncRangeGeometryEqual(
  a: SyncRangeGeometry | null,
  b: SyncRangeGeometry | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    viewportRectEqual(a.boundingRect, b.boundingRect) &&
    viewportRectEqual(a.clipRect, b.clipRect) &&
    viewportRectEqual(a.focusRect, b.focusRect) &&
    viewportRectListEqual(a.rects, b.rects) &&
    syncRangeRectsEqual(a.visible, b.visible)
  );
}

export function measureRemoteCursorGeometry(
  el: HTMLElement | null,
  cursor: SyncRemoteCursor | null,
  editor: Editor | null
): SyncRangeGeometry | null {
  if (!cursor || !cursor.selection || !el) return null;

  const doc = el.ownerDocument;
  const elRect = toViewportRect(readElementBoundingRect(el));
  const clipRect = readElementClipRect(el, {
    checkHidden: false,
    fallbackToElementRectOnZeroViewport: true,
    includeSelf: true,
  });
  const { anchor, focus } = cursor.selection;

  let rects: SyncViewportRect[] = [];
  if (doc && typeof doc.createRange === 'function') {
    const startDom = resolveDomPoint(el, anchor, editor);
    const endDom = resolveDomPoint(el, focus, editor);
    if (startDom && endDom) {
      try {
        const range = doc.createRange();
        const cmp =
          startDom.node === endDom.node
            ? startDom.offset - endDom.offset
            : startDom.node.compareDocumentPosition(endDom.node) & 2
              ? 1
              : -1;
        if (cmp <= 0) {
          range.setStart(startDom.node, startDom.offset);
          range.setEnd(endDom.node, endDom.offset);
        } else {
          range.setStart(endDom.node, endDom.offset);
          range.setEnd(startDom.node, startDom.offset);
        }
        const rawRects =
          typeof range.getClientRects === 'function'
            ? Array.from(range.getClientRects())
            : [];
        rects = rawRects
          .filter((r) => r.width > 0 || r.height > 0)
          .map(toViewportRect);
        if (
          rects.length === 0 &&
          typeof range.getBoundingClientRect === 'function'
        ) {
          const b = range.getBoundingClientRect();
          if (b.width > 0 || b.height > 0) {
            rects = [toViewportRect(b)];
          }
        }
      } catch {
        rects = [];
      }
    }
  }

  const lastRect = rects.at(-1);
  const fallbackBox = clipRect ?? elRect;
  const focusRect =
    (doc ? measureCaretRectAtPoint(doc, el, focus, editor) : null) ??
    (lastRect
      ? createViewportRect(
          lastRect.right,
          lastRect.top,
          lastRect.right + 2,
          lastRect.top + Math.max(1, lastRect.height)
        )
      : createViewportRect(
          fallbackBox.left,
          fallbackBox.top,
          fallbackBox.left + 2,
          fallbackBox.top + Math.max(1, fallbackBox.height || 18)
        ));

  if (rects.length === 0) {
    rects = [focusRect];
  }

  const boundingRect = unionViewportRects(rects) ?? focusRect;
  const clippedRects = clipRect ? cutViewportRects(rects, clipRect) : [];
  const effectiveFocusHeight = Math.max(focusRect.height, 16);
  const effectiveFocusRect: SyncViewportRect =
    effectiveFocusHeight > focusRect.height
      ? createViewportRect(
          focusRect.left,
          focusRect.top,
          focusRect.right,
          focusRect.top + effectiveFocusHeight
        )
      : focusRect;
  const clippedFocus = clipRect
    ? cutViewportRect(effectiveFocusRect, clipRect)
    : null;
  const visible: SyncRangeRects | null =
    clippedRects.length > 0 || clippedFocus !== null
      ? {
          boundingRect:
            (clippedRects.length > 0
              ? unionViewportRects(clippedRects)
              : null) ??
            clippedFocus ??
            boundingRect,
          focusRect: clippedFocus,
          rects: clippedRects,
        }
      : null;

  return {
    boundingRect,
    clipRect,
    focusRect,
    rects,
    visible,
  };
}
