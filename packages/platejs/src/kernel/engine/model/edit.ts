import { unbalanced } from './canonical';
import {
  type Piece,
  type Pos,
  addPieces,
  isClose,
  isOpen,
  isTextPiece,
  piecesSize,
  rangeError,
  sameMarks,
  sliceTree,
} from './doc';
import { must } from './loom-helpers';
import {
  type Change,
  type ElementJSON,
  type NodeJSON,
  type Props,
  type Tree,
  childAt,
  childBy,
  contentOf,
  element,
  elementId,
  isText,
  sizeOf,
  splice,
  treeOf,
} from './tree';

export type Attrs = Readonly<Record<string, unknown>>;
export interface Taken {
  readonly at: number;
  readonly from: Pos;
  readonly size: number;
}
export interface Edit {
  readonly from: Pos;
  readonly to: Pos;
  readonly insert?: readonly Piece[];
  readonly attrs?: Attrs;
  readonly node?: true;
  /** Writes each piece in the range, for what depends on what is there. */
  readonly ink?: (piece: Piece) => Piece;
  readonly taken?: readonly Taken[];
}
export function withAttrs<T extends Props>(props: T, attrs: Attrs): T {
  const { id: _, type, text, ...rest } = props;
  const next: Record<string, unknown> =
    text === undefined ? { id: elementId(props), type } : { text };
  for (const name of Object.keys({ ...rest, ...attrs }).sort()) {
    const value = name in attrs ? attrs[name] : rest[name];
    if (value === null || value === undefined) delete next[name];
    else next[name] = value;
  }
  return Object.freeze(next) as T;
}
export const patch = (
  pieces: readonly Piece[],
  attrs: Attrs,
  node?: true
): readonly Piece[] =>
  pieces.map((piece) => {
    if (isClose(piece) || isTextPiece(piece) === (node === true)) return piece;
    return isOpen(piece)
      ? { ...piece, open: withAttrs(piece.open, attrs) }
      : (withAttrs(piece as Props, attrs) as Piece);
  });
export const dip = (pieces: readonly Piece[]): [net: number, low: number] => {
  let net = 0;
  let low = 0;
  for (const piece of pieces) {
    if (isOpen(piece)) net += 1;
    else if (isClose(piece)) {
      net -= 1;
      low = Math.min(low, net);
    }
  }
  return [net, low];
};
export const inOrder = <T extends Pick<Edit, 'from' | 'to'>>(
  edits: readonly T[]
): readonly T[] =>
  edits.length < 2
    ? edits
    : [...edits].sort(
        (a, b) =>
          a.from - b.from || Number(a.to > a.from) - Number(b.to > b.from)
      );
/** Lets a caller complete the children that an edit leaves behind. */
export interface Settle {
  content(this: void, items: readonly NodeJSON[]): readonly NodeJSON[];
  change(this: void, content: Tree, change: Change): Change;
}
/**
 * Writes edits, which are in order, in one walk down the tree. Each edit goes in the innermost element that it leaves
 * whole. The children that it touches there are built again from their tokens, and text with equal marks joins.
 */
export function applyEdits(
  root: Tree,
  edits: readonly Edit[],
  settle?: Settle
): Tree {
  let next = 0;
  /** Null when an edit takes or adds an end of the element around this content. */
  const walk = (content: Tree, start: Pos): Tree | null => {
    const { count, size } = content;
    const at = (pos: Pos) =>
      pos < size
        ? childAt(content, pos)
        : { node: undefined, index: count, start: size };
    const changes: Change[] = [];
    for (
      let edit = edits[next];
      edit && edit.from - start <= size;
      edit = edits[next]
    ) {
      const from = edit.from - start;
      let { node, index, start: pos } = at(from);
      let run: NodeJSON[] = [];
      let to = index + 1;
      const first = next;
      const inside =
        node && !isText(node) && from > pos
          ? walk(contentOf(node), start + pos + 1)
          : null;
      if (node && inside) run = [element(node, inside)];
      else if (
        node?.children &&
        edit.node &&
        edit.attrs &&
        from === pos &&
        (edits[next + 1]?.from ?? Infinity) >= edit.from + sizeOf(node)
      ) {
        next += 1;
        run = [
          element(withAttrs(node, edit.attrs), contentOf(node as ElementJSON)),
        ];
      } else {
        next = first;
        if (index && from === pos) {
          const prior = childBy(content, index - 1);
          const { text } = prior.node;
          if (text && !(node && isText(node) && sameMarks(prior.node, node))) {
            ({ node, index, start: pos } = prior);
          }
        }
        /** The elements that are open, each with the children it follows. */
        const open: Array<{ head: Props; before: NodeJSON[] }> = [];
        let isOut = false;
        const add = (pieces: readonly Piece[], isNew = false) => {
          for (const [i, piece] of pieces.entries()) {
            if (isOpen(piece)) {
              open.push({ head: piece.open, before: run });
              run = [];
            } else if (isClose(piece)) {
              const outer = open.pop();
              if (!outer) isOut = true;
              else {
                const own = treeOf(settle?.content(run) ?? run);
                run = outer.before;
                run.push(element(outer.head, own));
              }
            } else if (!isText(piece) || (isNew && i)) run.push(piece);
            else if (piece.text) addPieces(run, [piece]);
          }
        };
        let high = from;
        for (; ; next += 1) {
          const later = edits[next];
          const a = later ? later.from - start : Infinity;
          // An edit in the next child, or right after an adjacent text leaf, goes along so equal text coalesces.
          const beside = a > high && at(high).node;
          if (
            a > high &&
            !(
              beside &&
              (isText(beside)
                ? a <= high + sizeOf(beside)
                : a < high + sizeOf(beside))
            )
          ) {
            add(sliceTree(content, pos, high));
            pos = high;
            if (!open.length || !later) break;
          }
          const {
            attrs,
            ink,
            insert = [],
            node: isNode,
            to: end,
          } = must(later);
          const b = end - start;
          if (a < pos) rangeError('Overlapping edits');
          if (b > size) return null;
          add(sliceTree(content, pos, a));
          add(insert, true);
          const own = sliceTree(content, a, b);
          if (ink) add(own.map(ink));
          if (attrs) add(patch(own, attrs, isNode));
          if (isOut) return null;
          pos = b;
          ({ node, index: to, start: high } = at(b));
          if (node && (high < b || isText(node))) {
            to += 1;
            high += sizeOf(node);
          }
        }
        if (isOut || open.length) return null;
        const change = { from: index, to, run };
        changes.push(settle?.change(content, change) ?? change);
        continue;
      }
      changes.push({ from: index, to, run });
    }
    return changes.length ? splice(content, changes) : content;
  };
  return walk(root, 0) ?? unbalanced();
}
export function mapEdits(edits: readonly Edit[], pos: Pos, assoc: -1 | 1): Pos {
  if (pos === 0 && assoc < 0) return 0;
  const token = assoc < 0 ? pos - 1 : pos;
  let total = 0;
  let shift = 0;
  let gap: Pos | null = null;
  for (const { from, to, insert, attrs, taken } of edits) {
    for (const { at, from: old, size } of taken ?? []) {
      if (token >= old && token < old + size) {
        return from + total + at + pos - old;
      }
    }
    if (attrs) continue;
    const added = insert ? piecesSize(insert) : 0;
    if (token >= from && token < to) {
      gap ??= from + total + (assoc < 0 ? 0 : added);
    }
    total += added - (to - from);
    if (from <= token) shift = total;
  }
  return gap ?? pos + shift;
}
export function changedRanges(edits: readonly Edit[]): Array<[Pos, Pos]> {
  const ranges: Array<[Pos, Pos]> = [];
  let shift = 0;
  for (const { from, to, insert, attrs } of edits) {
    const added = attrs ? to - from : insert ? piecesSize(insert) : 0;
    const start = from + shift;
    const last = ranges.at(-1);
    if (last && last[1] >= start) last[1] = start + added;
    else ranges.push([start, start + added]);
    shift += added - (to - from);
  }
  return ranges;
}
