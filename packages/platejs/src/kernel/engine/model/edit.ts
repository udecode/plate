import { unbalanced } from './canonical';
import {
  type Frame,
  type Piece,
  type Pos,
  Builder,
  innermost,
  isClose,
  isOpen,
  isTextPiece,
  piecesSize,
  rangeError,
  resolve,
  shared,
  sameMarks,
  sliceTree,
} from './doc';
import { must } from './loom-helpers';
import {
  type Change,
  type NodeJSON,
  type Props,
  type Tree,
  childBy,
  contentOf,
  element,
  elementId,
  isText,
  sizeOf,
  splice,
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
interface Cluster {
  readonly from: Pos;
  to: Pos;
  readonly edits: Edit[];
  level: number;
}
function clustersOf(tree: Tree, edits: readonly Edit[]): Cluster[] {
  const clusters: Cluster[] = [];
  let current: Cluster | null = null;
  let depth = 0;
  for (const edit of edits) {
    const { from, to, insert, attrs } = edit;
    const start = resolve(tree, from);
    if (current) {
      const last = resolve(tree, current.to);
      if (depth === last.length && from > current.to) current = null;
      else {
        const low = depth - last.length + shared(last, start);
        current.level = Math.min(current.level, low);
        depth += start.length - last.length;
      }
    }
    if (!current) {
      current = { from, to, edits: [], level: start.length };
      clusters.push(current);
      depth = start.length;
    }
    if (insert) {
      const [net, low] = dip(insert);
      current.level = Math.min(current.level, depth + low);
      depth += net;
    }
    if (attrs) depth += resolve(tree, to).length - start.length;
    current.edits.push(edit);
    current.to = Math.max(current.to, to);
  }
  return clusters;
}
interface Part {
  readonly cluster: Cluster;
  readonly path: readonly Frame[];
  readonly from: number;
  readonly to: number;
  readonly low: Pos;
  readonly high: Pos;
}
function partOf(tree: Tree, cluster: Cluster): Part {
  const [first, last] = [cluster.from, cluster.to].map((pos) =>
    resolve(tree, pos)
  );
  const depth = Math.min(cluster.level, shared(must(first), must(last))) - 1;
  if (depth < 0) unbalanced();
  const outer = must(must(first)[depth]);
  const { content, start } = outer;
  let { index: from, childStart: low } = outer;
  let { index: to, childStart: high } = must(must(last)[depth]);
  if (from > 0 && content.types & 1n && low === cluster.from) {
    const { node, start: at } = childBy(content, from - 1);
    const next = from < content.count && childBy(content, from).node;
    if (
      isText(node) &&
      node.text &&
      !(next && isText(next) && sameMarks(node, next))
    ) {
      [from, low] = [from - 1, start + at];
    }
  }
  if (to < content.count) {
    const { node, start: at } = childBy(content, to);
    if (high < cluster.to || isText(node)) {
      [to, high] = [to + 1, start + at + sizeOf(node)];
    }
  }
  return {
    cluster,
    path: must(first).slice(0, depth + 1),
    from,
    to,
    low,
    high,
  };
}
function partsOf(tree: Tree, edits: readonly Edit[]): readonly Part[] {
  const parts: Part[] = [];
  for (const cluster of clustersOf(tree, edits)) {
    let part = partOf(tree, cluster);
    for (let last = parts.at(-1); last; last = parts.at(-1)) {
      const isNext =
        last.path.length === part.path.length && last.high === part.low;
      if (last.high <= part.low && !isNext) break;
      parts.pop();
      const { from, edits: own, level } = last.cluster;
      const { to, edits: others, level: other } = part.cluster;
      for (const edit of others) own.push(edit);
      part = partOf(tree, {
        from,
        to: Math.max(last.cluster.to, to),
        edits: own,
        level: Math.min(level, other),
      });
    }
    parts.push(part);
  }
  return parts;
}
export const inOrder = (edits: readonly Edit[]): readonly Edit[] =>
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
function rebuilt(
  { cluster, path, low, high }: Part,
  settle?: Settle
): readonly NodeJSON[] {
  const { content, start } = innermost(path);
  const builder = new Builder();
  builder.settle = settle?.content;
  const cut = (from: Pos, to: Pos) =>
    sliceTree(content, from - start, to - start);
  const add = (pieces: readonly Piece[]) => {
    for (const piece of pieces) builder.piece(piece);
  };
  let pos = low;
  for (const { from, to, insert, attrs, node } of cluster.edits) {
    if (from < pos) rangeError('Overlapping edits');
    add(cut(pos, from));
    pos = to;
    insert?.forEach((piece, i) => builder.piece(piece, i > 0));
    if (attrs) add(patch(cut(from, to), attrs, node));
  }
  add(cut(pos, high));
  return builder.done();
}
export function applyEdits(
  root: Tree,
  edits: readonly Edit[],
  settle?: Settle
): Tree {
  const open: Array<{ frame: Frame; index: number; changes: Change[] }> = [];
  const close = (): Tree => {
    const { frame, index, changes } = must(open.pop());
    const content = splice(frame.content, changes);
    if (frame.node) {
      const run = [element(frame.node, content)];
      must(open.at(-1)).changes.push({ from: index, to: index + 1, run });
    }
    return content;
  };
  for (const part of partsOf(root, edits)) {
    const { path, from, to } = part;
    while (
      open.length &&
      must(open.at(-1)).frame.start !== path[open.length - 1]?.start
    ) {
      close();
    }
    for (let i = open.length; i < path.length; i += 1) {
      open.push({
        frame: must(path[i]),
        index: path[i - 1]?.index ?? 0,
        changes: [],
      });
    }
    const edit = part.cluster.edits.length === 1 && part.cluster.edits[0];
    if (edit && edit.node && edit.attrs) {
      const i = innermost(path).index;
      const prev = childBy(innermost(path).content, i).node;
      if (!isText(prev) && prev.children) {
        const node = element(withAttrs(prev, edit.attrs), contentOf(prev));
        must(open.at(-1)).changes.push({ from: i, to: i + 1, run: [node] });
        continue;
      }
    }
    const change = { from, to, run: rebuilt(part, settle) };
    must(open.at(-1)).changes.push(
      settle?.change(innermost(path).content, change) ?? change
    );
  }
  let tree = root;
  while (open.length) tree = close();
  return tree;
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
