import * as C from '../core';
import { optRoot } from '../core/tx-utils';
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
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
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
  if (d.caretPositionFromPoint) {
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
  const legacyCaret = Reflect.get(doc, 'caretRangeFromPoint') as
    | ((x: number, y: number) => Range | null)
    | undefined;
  const r = legacyCaret?.call(doc, x, y);
  return r?.startContainer
    ? { node: r.startContainer, offset: r.startOffset }
    : null;
}

/** Maps viewport coordinates inside an editable host to a model Point. */
export function posAtCoords(
  editable: HTMLElement,
  getBlock: (index: number) => C.Descendant | null,
  x: number,
  y: number,
  fromDOMPointFn: typeof fromDOMPoint = fromDOMPoint,
  hintIdx?: number
): C.Point | null {
  const hit = caretPointFromCoords(editable.ownerDocument, x, y, editable);
  return hit && editable.contains(hit.node)
    ? fromDOMPointFn(editable, getBlock, hit.node, hit.offset, hintIdx)
    : null;
}

export function rangeForClick(
  editor: C.Editor,
  point: C.Point,
  detail: number,
  root?: string
): C.TextSelection {
  const make = (anchor: C.Point, focus = anchor): C.TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...optRoot(root),
  });
  if (detail >= 3) {
    const i = point.path[0] ?? 0;
    const block = C.blockAt(editor, i, root);
    if (C.isElementNode(block)) {
      return make(
        { offset: 0, path: findFirstLeafPath(block.children, [i]) },
        findLastLeafPoint(block, [i])
      );
    }
  }
  if (detail === 2) {
    const leaf = C.nodeGet(editor, point.path, root);
    if (C.isTextNode(leaf) && leaf.text.length) {
      const { text } = leaf;
      let s = Math.min(point.offset, text.length);
      let e = s;
      const w = (i: number) =>
        i >= 0 && i < text.length && /[\p{L}\p{M}\p{N}_]/u.test(text[i]);
      if (w(s) || w(s - 1)) {
        while (w(s - 1)) s -= 1;
        while (w(e)) e += 1;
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
