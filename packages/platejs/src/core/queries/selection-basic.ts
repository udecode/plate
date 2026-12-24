import { getNodeAt, isSafeObjectKey } from '../clone';
import { type Reader, readStateOf } from '../read-state';
import { resolveSelectionRoot } from '../selection-root';
import {
  type Descendant,
  isTextNode,
  type Point,
  type Selection,
} from '../types';

const EMPTY_NODES: readonly Descendant[] =
  /*#__PURE__*/
  Object.freeze([]);

/** Returns the active selection visible to `reader` (already projected/clamped in views). */
export function selectionGet(reader: Reader):
  | (Selection & {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    })
  | null {
  const state = readStateOf(reader);
  const sel = state.destroyed ? null : state.selection;
  return sel &&
    (state.root === undefined ||
      (resolveSelectionRoot(sel) ?? 'main') === state.root)
    ? (sel as Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    : null;
}

/** Returns true when `reader` has a non-null visible selection (or when `sel` points to existing nodes). */
export const selectionIsValid = (
  reader: Reader,
  sel?: Selection | null
): boolean => {
  if (sel === undefined) return selectionGet(reader) !== null;
  if (sel?.kind !== 'text') return Boolean(sel);
  const state = readStateOf(reader);
  if (state.destroyed) return false;
  const rawRoot = sel.root ?? state.root;
  const r = rawRoot === 'main' ? undefined : rawRoot;
  const nodes =
    r === undefined
      ? state.doc.children
      : isSafeObjectKey(r) &&
          state.doc.roots &&
          Object.hasOwn(state.doc.roots, r)
        ? state.doc.roots[r]
        : EMPTY_NODES;
  return (
    isTextNode(getNodeAt(nodes, sel.anchor.path)) &&
    isTextNode(getNodeAt(nodes, sel.focus.path))
  );
};
