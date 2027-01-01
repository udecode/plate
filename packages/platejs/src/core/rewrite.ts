import { setMark } from './format';
import { sameJson } from './json';
import { ends, isInline, isTextblock, point, span, widthOf } from './read';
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
} from './types';
import { replace, writeProps } from './verbs';
import { DiffOp, semanticWordDiff, trimDiff } from './word-diff';

type Nodes = readonly NodeJSON[];
const WORDS = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
/** Most pairs of nodes that are compared to line up two lists. Longer lists are replaced where they differ. */
const MAX_PAIRS = 250_000;

export const propsOf = ({
  type: _,
  id: _id,
  children: _in,
  ...props
}: NodeJSON) => props as Props;
export const marksOf = ({ text: _, ...marks }: TextNode) => marks as Props;
/** Adds a node to a list. A text continues the one at the end when both have the same marks. */
export function addNode(list: NodeJSON[], node: NodeJSON): void {
  const last = list.at(-1);
  if (
    last &&
    isTextNode(last) &&
    isTextNode(node) &&
    sameJson(marksOf(last), marksOf(node))
  ) {
    list[list.length - 1] = { ...last, text: last.text + node.text };
  } else list.push(node);
}
/** A node without ids, which another writer of the same content cannot know. */
export const shapeOf = (state: EditorState, node: NodeJSON): string => {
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

const hasShared = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  [...a].some((id) => b.has(id));

/** Merges hunks that move an id across one another so a single replace avoids transient duplicate-id refusals. */
function coalesceMovedIdHunks(
  before: Nodes,
  after: Nodes,
  hunksDesc: readonly Hunk[]
): readonly Hunk[] {
  if (hunksDesc.length <= 1) return hunksDesc;
  const make = (
    from: number,
    to: number,
    afterFrom: number,
    afterTo: number
  ) => {
    const nodes = after.slice(afterFrom, afterTo);
    return {
      afterFrom,
      afterTo,
      delIds: collectIds(before.slice(from, to)),
      from,
      insIds: collectIds(nodes),
      nodes,
      to,
    };
  };
  // Track each hunk's corresponding after-slice bounds via cumulative delta.
  let delta = 0;
  const merged: Array<ReturnType<typeof make>> = [];
  for (const h of [...hunksDesc].reverse()) {
    const afterFrom = h.from + delta;
    const afterTo = afterFrom + h.nodes.length;
    delta += h.nodes.length - (h.to - h.from);
    const cur = make(h.from, h.to, afterFrom, afterTo);
    const index = merged.findIndex(
      (prev) =>
        hasShared(cur.insIds, prev.delIds) || hasShared(cur.delIds, prev.insIds)
    );
    const first = merged[index];
    if (!first) merged.push(cur);
    else {
      merged.splice(
        index,
        merged.length,
        make(first.from, cur.to, first.afterFrom, cur.afterTo)
      );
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
export const isAlike = (
  state: EditorState,
  a: NodeJSON,
  b: NodeJSON
): boolean =>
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
  for (const [, place, node] of tx.state.doc.nodes(span(at, at + 1, root))) {
    if (place.pos === at) {
      writeProps(tx, node, point(at, root), {
        ...Object.fromEntries(gone),
        ...nextProps,
        type: b.type,
      });
      return;
    }
  }
}
/** The runs between two offsets of a text. */
function cutRuns(
  runs: readonly TextNode[],
  from: number,
  to: number
): TextNode[] {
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
  /** Where the text starts that new text comes in for. */
  let low = start;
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
      const runs = cutRuns(b, j, j + length);
      const from = low;
      // One step, so that the new text stands in front of the old, as when somebody types over it.
      if (from < at) edits.pop();
      edits.push(() => replace(tx, from, at, root, runs));
      j += length;
      low = at;
    } else {
      edits.push(
        ...remark(
          tx,
          cutRuns(a, i, i + length),
          cutRuns(b, j, j + length),
          at,
          root
        )
      );
      i += length;
      j += length;
      low = start + i;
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
    for (const old of cutRuns(a, at, end)) {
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

// ---- parts of a text block

/** The text of a node, without a sign of where its elements start and end. */
export const flat = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(flat).join('') : node.text;

/** A replaced part of a text: `from` to `to` of the old one, for `start` to `end` of the new one. */
export interface TextHunk {
  from: number;
  to: number;
  start: number;
  end: number;
}
/** What to replace in one text to get another, in whole words and from the start to the end. */
export function diff(before: string, after: string): readonly TextHunk[] {
  const hunks: TextHunk[] = [];
  let i = 0;
  let j = 0;
  for (const [op, { length }] of semanticWordDiff(before, after, WORDS)) {
    if (op === DiffOp.Equal) {
      i += length;
      j += length;
      continue;
    }
    let hunk = hunks.at(-1);
    if (hunk?.to !== i || hunk.end !== j) {
      hunk = { from: i, to: i, start: j, end: j };
      hunks.push(hunk);
    }
    if (op === DiffOp.Insert) {
      j += length;
      hunk.end = j;
    } else {
      i += length;
      hunk.to = i;
    }
  }
  return hunks;
}

/**
 * The inline content between two offsets of its text. An element without text, such as a mention, is at an offset and
 * not in it, so the last two arguments say whether one that is right at an edge comes along.
 */
export function cut(
  nodes: Nodes,
  from: number,
  to: number,
  withLeft = false,
  withRight = false
): NodeJSON[] {
  const out: NodeJSON[] = [];
  let offset = 0;
  for (const node of nodes) {
    const { length } = flat(node);
    const end = offset + length;
    const low = Math.max(0, from - offset);
    const high = Math.min(length, to - offset);
    if (isElementNode(node) && length === 0) {
      if (
        (offset > from || (withLeft && offset === from)) &&
        (offset < to || (withRight && offset === to))
      ) {
        out.push(node);
      }
    } else if (low < high) {
      out.push(
        isElementNode(node)
          ? {
              ...node,
              children: cut(
                node.children,
                low,
                high,
                offset > from || withLeft,
                end < to || withRight
              ),
            }
          : { ...node, text: node.text.slice(low, high) }
      );
    }
    offset = end;
  }
  return out;
}

/** The runs of text in a block, with their offsets in its text and their positions after its start. */
function runsOf(state: EditorState, block: ElementNode) {
  const runs: Array<
    Readonly<{ at: number; from: number; node: TextNode; to: number }>
  > = [];
  let offset = 0;
  const walk = (nodes: Nodes, start: number) => {
    let at = start;
    for (const node of nodes) {
      if (!isElementNode(node)) {
        const to = offset + node.text.length;
        runs.push({ at, from: offset, node, to });
        offset = to;
      } else if (!state.schema.nodes[node.type]?.void) {
        walk(node.children, at + 1);
      }
      at += widthOf(state, node);
    }
  };
  walk(block.children, 1);
  return runs;
}

/**
 * Replaces text in a block that starts at `at`. Links, mentions and marks around it stay, because plain text cannot say
 * that they have to go.
 */
export function patchText(
  tx: Transaction,
  block: ElementNode,
  at: number,
  root: string | undefined,
  from: number,
  to: number,
  insert: Nodes
): void {
  const runs = runsOf(tx.state, block);
  const first =
    runs.find((run) => run.to > from || (run.to === from && from === to)) ??
    runs.at(-1);
  if (!first) {
    if (from || to) tx.refuse('invalid');
    replace(tx, at + 1, at + 1, root, insert);
    return;
  }
  const added = insert.map((node) =>
    isTextNode(node) ? { ...first.node, ...node } : node
  );
  for (const run of runs.reverse()) {
    const low = Math.max(run.from, from);
    const high = Math.min(run.to, to);
    if (low >= high && run !== first) continue;
    const start = at + run.at - run.from;
    replace(
      tx,
      start + low,
      start + high,
      root,
      run === first ? added : [],
      'precise'
    );
  }
}

/** Gives a block another text and changes nothing else in it. */
export function patchPlain(
  tx: Transaction,
  block: ElementNode,
  at: number,
  root: string | undefined,
  text: string,
  from = 0,
  to = flat(block).length
): void {
  for (const hunk of [...diff(flat(block).slice(from, to), text)].reverse()) {
    const word = text.slice(hunk.start, hunk.end);
    patchText(
      tx,
      block,
      at,
      root,
      from + hunk.from,
      from + hunk.to,
      word ? [{ text: word }] : []
    );
  }
}

/**
 * The position after the start of a block that an offset in its text stands for. Elements without text and the edges of
 * a link share an offset with the text next to them, so `affinity` says on which side of them it is.
 */
export function caretAt(
  state: EditorState,
  block: ElementNode,
  offset: number,
  affinity: 'after' | 'before' = 'after'
): number {
  let at = 1;
  let left = offset;
  for (const child of block.children) {
    const { length } = flat(child);
    if (left === 0 && affinity === 'before') return at;
    if (left < length || (left === length && affinity === 'before')) {
      return (
        at +
        (isElementNode(child) ? caretAt(state, child, left, affinity) : left)
      );
    }
    at += widthOf(state, child);
    left -= length;
  }
  return at;
}
