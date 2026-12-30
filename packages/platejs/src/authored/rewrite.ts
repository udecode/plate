import { setMark } from '../core/format';
import {
  ends,
  isInline,
  isTextblock,
  point,
  span,
  widthOf,
} from '../core/read';
import {
  type EditorState,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Props,
  type Span,
  type TextNode,
  type Transaction,
} from '../core/types';
import { replace, writeProps } from '../core/verbs';
import { DiffOp, semanticWordDiff, trimDiff } from '../core/word-diff';

type Nodes = readonly NodeJSON[];
const WORDS = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
/** Most pairs of nodes that are compared to line up two lists. Longer lists are replaced where they differ. */
const MAX_PAIRS = 250_000;

const propsOf = ({ type: _, id: _id, children: _in, ...props }: NodeJSON) =>
  props as Props;
const marksOf = ({ text: _, ...marks }: TextNode) => marks as Props;
/** A node without ids, which another writer of the same content cannot know. */
const shapeOf = (state: EditorState, node: NodeJSON): string => {
  const stripVoidChildren = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(stripVoidChildren);
    const record = value as Record<string, unknown>;
    const isVoid =
      typeof record.type === 'string' &&
      !!state.schema.nodes[record.type]?.void;
    return Object.fromEntries(
      Object.entries(record)
        .filter(([key]) => key !== 'id' && !(isVoid && key === 'children'))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, entry]) => [key, stripVoidChildren(entry)])
    );
  };
  return JSON.stringify(stripVoidChildren(node));
};

interface Hunk {
  readonly from: number;
  readonly to: number;
  readonly nodes: Nodes;
}
/** What to replace in one list to get another, from the end to the start. */
function hunksOf(
  state: EditorState,
  before: Nodes,
  after: Nodes
): readonly Hunk[] {
  const a = before.map((node) => shapeOf(state, node));
  const b = after.map((node) => shapeOf(state, node));
  const { start, m, n } = trimDiff(a, b, Object.is);
  if (start === m && start === n) return [];
  const height = m - start;
  const width = n - start;
  if (height * width > MAX_PAIRS) {
    return [{ from: start, to: m, nodes: after.slice(start, n) }];
  }
  // The longest list that both have in common, counted from the end.
  const row = width + 1;
  const common = new Uint32Array((height + 1) * row);
  const at = (i: number, j: number) => common[i * row + j] ?? 0;
  for (let i = height - 1; i >= 0; i -= 1) {
    for (let j = width - 1; j >= 0; j -= 1) {
      common[i * row + j] =
        a[start + i] === b[start + j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const hunks: Hunk[] = [];
  let [i, j, from, first] = [0, 0, 0, 0];
  const close = () => {
    if (i > from || j > first) {
      hunks.push({
        from: start + from,
        to: start + i,
        nodes: after.slice(start + first, start + j),
      });
    }
  };
  while (i < height || j < width) {
    if (i < height && j < width && a[start + i] === b[start + j]) {
      close();
      i += 1;
      j += 1;
      [from, first] = [i, j];
    } else if (j >= width || (i < height && at(i + 1, j) >= at(i, j + 1))) {
      i += 1;
    } else j += 1;
  }
  close();
  return hunks.reverse();
}

/**
 * Turns content into other content with small edits, so that a suggestion holds only what differs. The range has to go
 * from the start of a block to the end of one, and it is the whole document when omitted.
 */
export function rewriteContent(
  tx: Transaction,
  nodes: Nodes,
  range: Span = span(0, tx.state.doc.size())
): void {
  const { from, to, root } = ends(range);
  const before = tx.state.doc.slice(span(from, to, root)).value.children;
  rewriteList(tx, before, nodes, from, root);
}
function collectIds(nodes: Nodes, out = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (isElementNode(node)) {
      if (typeof node.id === 'string') out.add(node.id);
      collectIds(node.children, out);
    }
  }
  return out;
}

/** Merges hunks that move an id across one another so a single replace avoids transient duplicate-id refusals. */
function coalesceMovedIdHunks(
  before: Nodes,
  after: Nodes,
  hunksDesc: readonly Hunk[]
): readonly Hunk[] {
  if (hunksDesc.length <= 1) return hunksDesc;
  const hunks = [...hunksDesc].reverse();
  // Track each hunk's corresponding after-slice bounds via cumulative delta.
  let delta = 0;
  const spans = hunks.map((h) => {
    const afterFrom = h.from + delta;
    const afterTo = afterFrom + h.nodes.length;
    delta += h.nodes.length - (h.to - h.from);
    return {
      ...h,
      afterFrom,
      afterTo,
      delIds: collectIds(before.slice(h.from, h.to)),
      insIds: collectIds(h.nodes),
    };
  });
  const merged: typeof spans = [];
  for (const cur of spans) {
    let overlapIdx = -1;
    for (let i = 0; i < merged.length; i += 1) {
      const prev = merged[i];
      if (!prev) continue;
      let shares = false;
      for (const id of cur.insIds) if (prev.delIds.has(id)) shares = true;
      for (const id of cur.delIds) if (prev.insIds.has(id)) shares = true;
      if (shares) {
        overlapIdx = i;
        break;
      }
    }
    if (overlapIdx === -1) {
      merged.push(cur);
    } else {
      const first = merged[overlapIdx];
      const { from } = first;
      const { to } = cur;
      const { afterFrom } = first;
      const { afterTo } = cur;
      const nodes = after.slice(afterFrom, afterTo);
      merged.splice(overlapIdx, merged.length - overlapIdx, {
        afterFrom,
        afterTo,
        delIds: collectIds(before.slice(from, to)),
        from,
        insIds: collectIds(nodes),
        nodes,
        to,
      });
    }
  }
  return merged.reverse();
}

function rewriteList(
  tx: Transaction,
  before: Nodes,
  after: Nodes,
  start: number,
  root: string | undefined
): void {
  const { state } = tx;
  const places: number[] = [start];
  for (const node of before) {
    places.push((places.at(-1) ?? 0) + widthOf(state, node));
  }
  const placeOf = (index: number) => places[index] ?? start;
  for (const { from, to, nodes } of coalesceMovedIdHunks(
    before,
    after,
    hunksOf(state, before, after)
  )) {
    const old = before.slice(from, to);
    const texts = [...old, ...nodes];
    if (texts.every(isTextNode)) {
      rewriteText(
        tx,
        old.filter(isTextNode),
        nodes.filter(isTextNode),
        placeOf(from),
        root
      );
      continue;
    }
    // Nodes at the same place in both lists are the same one with changes, when they are alike.
    let same = 0;
    const isPair = (index: number) => {
      const [a, b] = [old[index], nodes[index]];
      return !!a && !!b && isAlike(state, a, b);
    };
    while (isPair(same)) same += 1;
    const [low, high] = [placeOf(from + same), placeOf(to)];
    if (low < high || nodes.length > same) {
      replace(tx, low, high, root, nodes.slice(same));
    }
    for (let index = same - 1; index >= 0; index -= 1) {
      const [a, b] = [old[index], nodes[index]];
      const place = placeOf(from + index);
      if (isElementNode(a) && isElementNode(b)) {
        rewriteElement(tx, a, b, place, root);
      } else if (a && b) {
        replace(tx, place, placeOf(from + index + 1), root, [b]);
      }
    }
  }
}
/** Whether one node can become another by changes in it. */
const isAlike = (state: EditorState, a: NodeJSON, b: NodeJSON): boolean =>
  isElementNode(a) &&
  isElementNode(b) &&
  (a.type === b.type ||
    (!state.schema.nodes[a.type]?.void &&
      isTextblock(state, a.type) &&
      isTextblock(state, b.type) &&
      b.children.every((child) => isInline(state, child))));
function rewriteElement(
  tx: Transaction,
  a: ElementNode,
  b: ElementNode,
  at: number,
  root: string | undefined
): void {
  if (!tx.state.schema.nodes[a.type]?.void) {
    rewriteList(tx, a.children, b.children, at + 1, root);
  }
  const prevProps = propsOf(a);
  const nextProps = propsOf(b);
  if (
    a.type === b.type &&
    JSON.stringify(prevProps) === JSON.stringify(nextProps)
  ) {
    return;
  }
  const gone = Object.keys(prevProps).map((name) => [name, null]);
  const now = tx.state.doc.nodes(span(at, at + 1, root));
  for (const [, place, node] of now) {
    if (place.pos !== at) continue;
    writeProps(tx, node, point(at, root), {
      ...Object.fromEntries(gone),
      ...nextProps,
      type: b.type,
    });
    return;
  }
}
/** The runs between two offsets of a text. */
function cut(runs: readonly TextNode[], from: number, to: number): TextNode[] {
  let at = 0;
  return runs.flatMap((run) => {
    const text = run.text.slice(Math.max(0, from - at), Math.max(0, to - at));
    at += run.text.length;
    return text ? [{ ...run, text }] : [];
  });
}
function rewriteText(
  tx: Transaction,
  a: readonly TextNode[],
  b: readonly TextNode[],
  start: number,
  root: string | undefined
): void {
  const textOf = (runs: readonly TextNode[]) =>
    runs.map(({ text }) => text).join('');
  const edits: Array<() => void> = [];
  let i = 0;
  let j = 0;
  for (const [op, { length }] of semanticWordDiff(
    textOf(a),
    textOf(b),
    WORDS
  )) {
    const at = start + i;
    if (op === DiffOp.Delete) {
      edits.push(() => replace(tx, at, at + length, root, []));
      i += length;
    } else if (op === DiffOp.Insert) {
      const runs = cut(b, j, j + length);
      edits.push(() => replace(tx, at, at, root, runs));
      j += length;
    } else {
      edits.push(
        ...remark(tx, cut(a, i, i + length), cut(b, j, j + length), at, root)
      );
      i += length;
      j += length;
    }
  }
  for (const edit of edits.reverse()) edit();
}
/** Edits that give the marks of one text to the same text. */
function remark(
  tx: Transaction,
  a: readonly TextNode[],
  b: readonly TextNode[],
  start: number,
  root: string | undefined
): ReadonlyArray<() => void> {
  const edits: Array<() => void> = [];
  let at = 0;
  for (const run of b) {
    const end = at + run.text.length;
    const next = marksOf(run);
    let from = at;
    for (const old of cut(a, at, end)) {
      const marks = marksOf(old);
      const range = span(start + from, start + from + old.text.length, root);
      from += old.text.length;
      for (const name of new Set([
        ...Object.keys(marks),
        ...Object.keys(next),
      ])) {
        const value = next[name] ?? null;
        if (JSON.stringify(marks[name] ?? null) === JSON.stringify(value)) {
          continue;
        }
        edits.push(() => setMark(tx, name, value, range));
      }
    }
    at = end;
  }
  return edits;
}
