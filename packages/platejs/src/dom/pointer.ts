import {
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Point,
  type TextSelection,
  blockAt,
  nodeGet,
} from '../core';
import { elOf } from './dom-tree';
import { collectShadowRoots } from './foreign-surface';
import { findFirstLeafPath, findLastLeafPoint } from './input-helpers';
import { fromDOMPoint } from './input/points';

/** DOM node and offset resolved from a viewport coordinate hit-test. */
export interface CaretHitPoint {
  readonly node: Node;
  readonly offset: number;
}

type CaretDoc = Document & {
  caretPositionFromPoint?: (
    x: number,
    y: number,
    options?: { readonly shadowRoots?: readonly ShadowRoot[] }
  ) => { readonly offset: number; readonly offsetNode: Node | null } | null;
};

/** Canonical coordinate hit-test preferring `caretPositionFromPoint(x, y, { shadowRoots })` (`SPEC-01`). */
export function caretPointFromCoords(
  doc: Document,
  x: number,
  y: number,
  scope?: Node | readonly ShadowRoot[] | null
): CaretHitPoint | null {
  const shadowRoots = Array.isArray(scope)
    ? scope
    : scope
      ? collectShadowRoots(scope as Node)
      : [];
  const d = doc as CaretDoc;
  if (typeof d.caretPositionFromPoint === 'function') {
    let pos = null;
    try {
      pos = shadowRoots.length
        ? d.caretPositionFromPoint(x, y, { shadowRoots })
        : d.caretPositionFromPoint(x, y);
    } catch {
      pos = d.caretPositionFromPoint(x, y);
    }
    if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
  }
  const legacy: unknown = Reflect.get(doc, 'caretRangeFromPoint');
  const r =
    typeof legacy === 'function'
      ? (legacy as (cx: number, cy: number) => Range | null).call(doc, x, y)
      : null;
  return r?.startContainer
    ? { node: r.startContainer, offset: r.startOffset }
    : null;
}

/** Maps viewport coordinates inside an editable host to a model Point. */
export function posAtCoords(
  editable: HTMLElement,
  getBlock: (index: number) => Descendant | null,
  x: number,
  y: number,
  fromDOMPointFn: typeof fromDOMPoint = fromDOMPoint,
  hintIdx?: number
): Point | null {
  const hit = caretPointFromCoords(editable.ownerDocument, x, y, editable);
  return hit && editable.contains(hit.node)
    ? fromDOMPointFn(editable, getBlock, hit.node, hit.offset, hintIdx)
    : null;
}

export function rangeForClick(
  editor: Editor,
  point: Point,
  detail: number,
  root?: string
): TextSelection {
  const make = (anchor: Point, focus = anchor): TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...(root ? { root } : {}),
  });
  if (detail >= 3) {
    const i = point.path[0] ?? 0;
    const block = blockAt(editor, i, root);
    if (block && isElementNode(block)) {
      return make(
        { offset: 0, path: findFirstLeafPath(block.children, [i]) },
        findLastLeafPoint(block, [i])
      );
    }
  }
  if (detail === 2) {
    const leaf = nodeGet(editor, point.path, root);
    if (leaf && isTextNode(leaf) && leaf.text.length) {
      const { text } = leaf;
      let s = Math.min(point.offset, text.length);
      let e = s;
      const w = (i: number) =>
        i >= 0 && i < text.length && /[\p{L}\p{M}\p{N}_]/u.test(text[i]);
      if (w(s) || w(s - 1)) {
        while (w(s - 1)) s -= 1;
        if (w(e)) while (w(e)) e += 1;
      } else if (s < text.length) e += 1;
      if (e > s) {
        return make(
          { offset: s, path: point.path },
          { offset: e, path: point.path }
        );
      }
    }
  }
  return make(point);
}

export function createDesktopDragTracker(
  hit: (e: MouseEvent, down?: boolean) => Point | null,
  apply: (anchor: Point, focus: Point) => void
) {
  let anchor: Point | null = null;
  let dx = 0;
  let dy = 0;
  const clear = () => {
    anchor = null;
  };
  return {
    active: () => Boolean(anchor),
    clear,
    onDown(e: PointerEvent) {
      const t = elOf(e.target);
      const ed = e.currentTarget instanceof Node ? e.currentTarget : null;
      const chrome = t?.closest(
        'button,[data-editor-drag-handle],[draggable="true"]'
      );
      anchor =
        (t &&
          (!t.isContentEditable ||
            (chrome && (!ed || (chrome !== ed && ed.contains(chrome)))))) ||
        e.defaultPrevented ||
        e.button ||
        e.shiftKey ||
        e.detail > 1 ||
        e.pointerType === 'touch'
          ? null
          : hit(e, true);
      dx = e.clientX;
      dy = e.clientY;
    },
    onMove(e: PointerEvent) {
      if (!anchor) return;
      if (!(e.buttons & 1)) {
        clear();
        return;
      }
      if (Math.max(Math.abs(e.clientX - dx), Math.abs(e.clientY - dy)) < 3) {
        return;
      }
      const f = hit(e);
      if (f) apply(anchor, f);
    },
  };
}
