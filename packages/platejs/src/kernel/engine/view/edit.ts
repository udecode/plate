import type {
  Doc,
  EditorState,
  Point,
  Slice,
  Span,
  Transaction,
} from '../../model';
import { elementAt, withoutIds } from '../../model/slice';
import type { InputIntent } from '../../view/types';

export { point } from '../../model/slice';

export const DEL = {
  kind: 'delete',
  backward: false,
} as const satisfies InputIntent;
/** Says that a value is there, which the code around it makes sure of. */
export function required<T>(value: T | null | undefined): T {
  return value as T;
}
export function span(anchor: Point, focus = anchor): Span {
  return { anchor, focus };
}
export function ordered({ anchor, focus }: Span): Span {
  return anchor.pos <= focus.pos ? span(anchor, focus) : span(focus, anchor);
}
export function isSame(a: Span | null | undefined, b: Span) {
  return (
    a?.anchor.pos === b.anchor.pos &&
    a.focus.pos === b.focus.pos &&
    a.anchor.root === b.anchor.root
  );
}
export function select(tx: Transaction, range: Span) {
  tx.step({ kind: 'selection', value: { kind: 'text', range } });
}
/** The innermost element around a place. */
export function block(state: EditorState, at: Point) {
  const { key } = state.doc.resolve(at).at(-1) ?? {};
  return key ? elementAt(state, key) : null;
}
export function sameBlock(doc: Doc, range: Span) {
  const key = doc.resolve(range.anchor).at(-1)?.key;
  return key !== undefined && key === doc.resolve(range.focus).at(-1)?.key;
}

/** Content to put in again. The blocks it was copied from can still be there, so it gets ids of its own. */
export const fresh = (insert: Slice): Slice => ({
  ...insert,
  value: { ...insert.value, children: withoutIds(insert.value.children) },
});
