import { batchOf, type Builder } from '../kernel/model/bulk';
import { facet } from './facet';
import { gridFacet } from './facets';
import {
  allowsMark,
  canMark,
  cellsIn,
  chainAt,
  childBeside,
  covered,
  elementOf,
  ends,
  hasAny,
  inkIn,
  isInked,
  innerText,
  isCollapsed,
  isInline,
  isTextblock,
  isTextOnly,
  marksAt,
  plainText,
  point,
  runsIn,
  sliceOf,
  span,
  textblockAt,
  widthOf,
  widthOfAll,
} from './read';
import { PARAGRAPH, schemaFacet } from './schema';
import {
  type Block,
  type EditorState,
  type ElementNode,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  type Point,
  type Props,
  type Selection,
  type Slice,
  type Span,
  type StillStep,
  type Transaction,
} from './types';

/** Granularity unit for directional deletion (`'character'`, `'word'`, or `'block'`). */
export type Unit = 'character' | 'word' | 'block';
export const EMPTY: ElementNode = { type: PARAGRAPH, children: [] };

/** Selects a range, a caret, or anything a selection can hold. */
export function select(
  tx: Transaction,
  target: Selection | Span | Point | null
): void {
  const value: Selection | null =
    target === null || 'kind' in target
      ? target
      : {
          kind: 'text',
          range: 'pos' in target ? { anchor: target, focus: target } : target,
        };
  tx.step({ kind: 'selection', value });
}
export const rangeIn = (tx: Transaction, target?: Span): Span =>
  target ?? covered(tx.state)[0] ?? tx.refuse('no-selection');
/** Runs an edit on each range, the last one first, so that no edit moves a range that still waits. */
export function onEach(
  tx: Transaction,
  target: Span | undefined,
  run: (range: Span) => void
): void {
  rangeIn(tx, target);
  for (const range of target ? [target] : covered(tx.state).reverse()) {
    run(range);
  }
}
/** Puts nodes in place of a range of one parent. `precise` refuses what the schema does not allow as it is. */
export const replace = (
  tx: Transaction,
  from: number,
  to: number,
  root: string | undefined,
  children: readonly NodeJSON[],
  fit: 'fit' | 'precise' = 'fit'
): void =>
  tx.step({
    kind: 'replace',
    range: span(from, to, root),
    insert: sliceOf(children),
    fit,
  });
/** Properties for an element, with null for each that it has and that a new type cannot have. */
function withType(tx: Transaction, node: NodeJSON, props: Props): Props {
  if ((props.type ?? node.type) === node.type) return props;
  const schema = facet(tx, schemaFacet);
  const gone = schema.invalid(schema, { ...node, ...props });
  return {
    ...Object.fromEntries(gone.map((name) => [name, null])),
    ...props,
  };
}
/** Sets the properties of an element at a place, and null removes one. What does not change is left out. */
export function writeProps(
  tx: Transaction,
  node: NodeJSON,
  at: Point,
  props: Props
): void {
  const set: Record<string, Json> = {};
  const unset: string[] = [];
  for (const [name, value] of Object.entries(withType(tx, node, props))) {
    if (node[name] === value) continue;
    if (value !== null) set[name] = value;
    else if (node[name] !== undefined) unset.push(name);
  }
  if (hasAny(set) || unset.length) tx.step({ kind: 'props', at, set, unset });
}
/** Takes selected nodes out and leaves a caret where the first one was, in an empty block if that was a block. */
function hollow(tx: Transaction): void {
  const { selection } = tx.state;
  if (cellsIn(tx.state)) {
    deleteRange(tx);
    return;
  }
  if (selection?.kind !== 'node') return;
  const [first = rangeIn(tx), ...rest] = covered(tx.state);
  const [key] = selection.keys;
  const node = key && tx.state.doc.node(key)?.value;
  for (const range of rest.reverse()) cut(tx, range);
  const { from, to, root } = ends(first);
  if (!node || isInline(tx.state, node)) deleteRange(tx, first);
  else {
    replace(tx, from, to, root, [EMPTY]);
    select(tx, point(from + 1, root));
  }
}

// ---- insert

/** Makes the caret hold on to what is on its right, so that it moves along when something goes in before that. */
function holdRight(tx: Transaction, pos: number, root: string | undefined) {
  const { selection } = tx.state;
  // While somebody types, each letter leaves it that way for the next one.
  const isHeld =
    selection?.kind === 'text' &&
    [selection.range.anchor, selection.range.focus].every(
      (at) => at.pos === pos && at.assoc === 1 && at.root === root
    );
  if (!isHeld) select(tx, span(pos, pos, root));
}

/** Types text in place of the selection or of a range. It takes on the marks around it. */
export function insertText(tx: Transaction, text: string, target?: Span): void {
  if (!text) return;
  if (facet(tx, gridFacet)?.type?.(tx, text, target)) return;
  if (!target) hollow(tx);
  const range = rangeIn(tx, target);
  const { root, ...edges } = ends(range);
  let { from, to } = edges;
  const [first] = from === to ? [] : runsIn(tx.state.doc, range);
  const marks = first?.marks ?? marksAt(tx.state, point(from, root));
  const inner = chainAt(tx.state, point(from, root)).at(-1);
  // Text over all of a link stays in the link, which would go away with its last letter.
  const isWhole =
    inner &&
    isInline(tx.state, inner.node) &&
    from === inner.start &&
    to === inner.end;
  if (from !== to && !isWhole) {
    deleteRange(tx, range);
    ({ from } = ends(rangeIn(tx)));
    to = from;
  }
  if (!target) holdRight(tx, to, root);
  const run = fitTo(tx, [{ ...marks, text }], from, root);
  replace(tx, from, to, root, run, 'precise');
  if (hasAny(tx.state.storedMarks)) tx.marks({});
}

/** Splits the block of text at a point with every inline element there. Returns the end of the left half. */
function cleave(tx: Transaction, at: Point, props: Props = {}): number {
  const { root } = at;
  let { pos } = at;
  let chain = chainAt(tx.state, at);
  // A point at the edge of an inline element leaves it, so that no empty one stays.
  for (let last = chain.at(-1); last; last = chain.at(-1)) {
    if (!isInline(tx.state, last.node)) break;
    if (pos === last.end) pos = last.end + 1;
    else if (pos === last.start) pos = last.at;
    else break;
    chain = chain.slice(0, -1);
  }
  const block = chain.findLastIndex(({ node }) =>
    isTextblock(tx.state, node.type)
  );
  const { node } = chain[block] ?? tx.refuse('no-text-block');
  // Only the new block gets the properties, so the inline elements in it are split on their own.
  const depth = chain.length - 1 - block;
  if (depth) tx.step({ kind: 'split', at: point(pos, root), depth, props: {} });
  pos += depth;
  const own = withType(tx, node, props);
  tx.step({ kind: 'split', at: point(pos, root), depth: 1, props: own });
  return pos;
}

/** Content without the marks that the schema does not let its elements have. `allows` speaks for what is around it. */
function fitMarks(
  state: EditorState,
  nodes: readonly NodeJSON[],
  allows: (name: string) => boolean
): readonly NodeJSON[] {
  return nodes.map((node) => {
    if (!isElementNode(node)) {
      return Object.fromEntries(
        Object.entries(node).filter(([name]) => name === 'text' || allows(name))
      ) as NodeJSON;
    }
    if (!node.children) return node;
    const own = (name: string) =>
      allowsMark(state, node.type, name) &&
      (!isInline(state, node) || allows(name));
    return { ...node, children: fitMarks(state, node.children, own) };
  });
}
/** Content without the marks that it cannot have at a place. */
const fitTo = (
  { state }: Transaction,
  nodes: readonly NodeJSON[],
  pos: number,
  root: string | undefined
) => fitMarks(state, nodes, (name) => canMark(state, name, point(pos, root)));
/** Puts in steps that leave every position where it is. Each reads what the one before it left, for its undo. */
export function putAll(tx: Transaction, edits: readonly StillStep[]): void {
  const open = batchOf(tx) as Builder | undefined;
  if (open) {
    for (const edit of open.own(edits)) {
      const tr = open.lower(edit);
      open.collect(edit, 0);
      open.apply(tr);
    }
  } else for (const edit of edits) tx.step(edit);
}
/**
 * Sets a mark on the text in some ranges, and null removes it. A toggle removes it when all of the text has it. A step
 * marks the text of one parent, so each run gets its own. An update of the editor puts them in together.
 */
export function markRanges(
  tx: Transaction,
  name: string,
  given: Json,
  ranges: readonly Span[],
  isToggle = false
): void {
  const all = inkIn(tx.state, name, ranges);
  const value = isToggle && isInked(all) ? null : given;
  const runs = all.filter(
    ({ old = null, isAllowed }) =>
      old !== value && (value === null || isAllowed)
  );
  if (!runs.length) return;
  const open = batchOf(tx);
  const { freeze } = Object;
  const props = (is: Json) => freeze(is === null ? {} : { [name]: is });
  const none = props(null);
  const add = props(open ? open.own(value) : value);
  let [was, last]: [typeof none, Json] = [none, null];
  // What goes into a set leaves the others in it, so an undo takes out only that.
  const isUnion = value !== null && tx.state.schema.marks[name] === 'set';
  for (const root of new Set(runs.map((run) => run.root))) {
    const edits = runs
      .filter((run) => run.root === root)
      .map(({ from, to, old = null }) => {
        if (old !== last) was = props((last = old));
        const range = freeze({
          anchor: freeze(point(from, root)),
          focus: freeze(point(to, root, -1)),
        });
        const rem = value === null ? was : none;
        const back = isUnion ? none : was;
        return [
          freeze({ kind: 'mark', range, add, rem }),
          freeze({ kind: 'mark', range, add: back, rem: add }),
        ] as const;
      });
    if (open) open.mark(edits);
    else {
      putAll(
        tx,
        edits.map(([edit]) => edit)
      );
    }
  }
}
/** Takes the marks out of a range that a type does not allow. */
function unmark(tx: Transaction, range: Span, type: string): void {
  if (!tx.state.schema.nodes[type]?.allowMarks) return;
  const { root } = ends(range);
  putAll(
    tx,
    // Each run gets its own step, since undo turns a step around and the runs can have other marks.
    [...runsIn(tx.state.doc, range)].flatMap(({ from, to, marks }) => {
      const rem = Object.fromEntries(
        Object.entries(marks).filter(
          ([name]) => !allowsMark(tx.state, type, name)
        )
      );
      return hasAny(rem)
        ? { kind: 'mark' as const, range: span(from, to, root), add: {}, rem }
        : [];
    })
  );
}
/** Takes the marks out of a block that a type does not allow, and turns inline elements into text where it holds only that. */
export function fitContent(tx: Transaction, block: Block, type: string): void {
  const { start, root, node } = block;
  let { end } = block;
  for (const child of isTextOnly(tx.state, type)
    ? [...node.children].reverse()
    : []) {
    const at = end - widthOf(tx.state, child);
    if (isElementNode(child)) {
      const text = plainText(tx.state, child);
      // The caret stays in the text of an element that only loses its shell.
      if (text && child.children?.length) {
        unwrap(tx, child.type, span(at + 1, at + 1, root));
      } else replace(tx, at, end, root, text ? [{ text }] : []);
    }
    end = at;
  }
  end = textblockAt(tx.state, point(start, root))?.end ?? start;
  unmark(tx, span(start, end, root), type);
}
/** Inserts content in place of the selection or of a range. Its open edges join the text around it. */
export function insertSlice(
  tx: Transaction,
  content: Slice,
  target?: Span
): void {
  let nodes = content.value.children;
  if (
    !target &&
    cellsIn(tx.state) &&
    facet(tx, gridFacet)?.paste(tx, content)
  ) {
    return;
  }
  if (nodes.length && !target) hollow(tx);
  const range = rangeIn(tx, target);
  const isCaret = ends(range).from === ends(range).to;
  if (!isCaret) deleteRange(tx, target);
  if (!nodes.length) return;
  const caret = rangeIn(tx, target && isCaret ? target : undefined).anchor;
  const { root } = caret;
  const block = textblockAt(tx.state, caret);
  // A block without marks, such as code, holds text and nothing else.
  if (tx.state.schema.nodes[block?.node.type ?? '']?.allowMarks?.length === 0) {
    const text = plainText(tx.state, { type: '', children: nodes });
    nodes = text ? [{ text }] : [];
  } else nodes = fitTo(tx, nodes, caret.pos, root);
  const isFlat = (node: NodeJSON | undefined): node is ElementNode =>
    !!node && isElementNode(node) && isTextblock(tx.state, node.type);
  const first = nodes[0];
  const only = nodes.length === 1 && content.openStart > 0 && isFlat(first);
  const inline = only
    ? first.children
    : nodes.every((node) => isInline(tx.state, node))
      ? nodes
      : null;
  if (inline || !block) {
    if (!target) holdRight(tx, caret.pos, root);
    const all = fitTo(tx, inline ?? nodes, caret.pos, root);
    replace(tx, caret.pos, caret.pos, root, all);
    return;
  }
  // An empty block gives way. One of the type that comes in stays, and takes over the content and the properties.
  if (block.start === block.end) {
    let from = block.at;
    let to = block.end + 1;
    if (isFlat(first) && first.type === block.node.type) {
      const { id: _, children, ...props } = first;
      const gone = Object.keys(block.node)
        .filter((name) => !(name in first) && name !== 'id')
        .map((name) => [name, null]);
      const all = { ...Object.fromEntries(gone), ...props };
      writeProps(tx, block.node, point(from, root), all);
      replace(tx, block.start, block.start, root, children);
      to += widthOfAll(tx.state, children);
      from = to;
      nodes = nodes.slice(1);
    }
    replace(tx, from, to, root, nodes);
    caretInto(tx, from + widthOfAll(tx.state, nodes), root, -1);
    return;
  }
  let middle = nodes;
  let left = cleave(tx, caret);
  if (content.openStart && isFlat(first)) {
    const text = fitTo(tx, first.children, left, root);
    if (text.length) replace(tx, left, left, root, text);
    left += widthOfAll(tx.state, text);
    middle = middle.slice(1);
  }
  const tip = middle.at(-1);
  const joins = content.openEnd > 0 && isFlat(tip) ? tip : null;
  if (joins) middle = middle.slice(0, -1);
  if (middle.length) replace(tx, left + 1, left + 1, root, middle);
  const tail = left + 2 + widthOfAll(tx.state, middle);
  if (joins?.children.length) {
    replace(tx, tail, tail, root, fitTo(tx, joins.children, tail, root));
  }
  const last = middle.at(-1);
  // Nothing stood after the caret, so nothing has to stand after what came in.
  if (!joins && caret.pos === block.end && last && isElementNode(last)) {
    replace(tx, tail - 1, tail + 1, root, []);
    caretInto(tx, tail - 1, root, -1);
  } else {
    const size = joins ? widthOfAll(tx.state, joins.children) : 0;
    select(tx, point(tail + size, root));
  }
}
/** Puts the caret in the nearest block of text on one side of a place. */
export function caretInto(
  tx: Transaction,
  pos: number,
  root: string | undefined,
  side: -1 | 1
): boolean {
  const block = nearest(tx.state, pos, root, side);
  if (block) select(tx, point(side < 0 ? block.end : block.start, root));
  return !!block;
}
function nearest(
  state: EditorState,
  pos: number,
  root: string | undefined,
  side: -1 | 1
): Block | null {
  const size = state.doc.size(root);
  for (let at = pos; at >= 0 && at <= size; at += side) {
    const block = textblockAt(state, point(at, root));
    if (block) return block;
  }
  return null;
}
/** Puts blocks before or after another one, or at a point between blocks. */
export function insertBlocks(
  tx: Transaction,
  nodes: readonly NodeJSON[],
  beside: NodeKey | Point,
  side: 'before' | 'after' = 'after'
): void {
  if (typeof beside !== 'string') {
    replace(tx, beside.pos, beside.pos, beside.root, nodes);
    return;
  }
  const { at, node, root } = elementOf(tx, beside) ?? tx.refuse('missing-node');
  const pos = side === 'before' ? at : at + widthOf(tx.state, node);
  replace(tx, pos, pos, root, nodes);
}

// ---- delete

/** Deletes the selection or a range, and joins the text on both sides of it. */
export function deleteRange(tx: Transaction, target?: Span): void {
  const { from, to, root } = ends(rangeIn(tx, target));
  if (from === to) return;
  const side = !target && cellsIn(tx.state) ? 1 : -1;
  let at = from;
  onEach(tx, target, (range) => {
    at = cut(tx, range);
  });
  at = Math.min(at, tx.state.doc.size(root));
  const pos = point(at, root);
  if (textblockAt(tx.state, pos)) select(tx, pos);
  else if (!caretInto(tx, at, root, side)) {
    caretInto(tx, at, root, side < 0 ? 1 : -1);
  }
}
/**
 * Removes part of one parent. When nothing would be left, an empty block takes its place, because the kernel repairs the
 * document after the update and the caret needs a place now. Returns how much shorter the parent is.
 */
function empty(
  tx: Transaction,
  from: number,
  to: number,
  root?: string
): number {
  const parent = chainAt(tx.state, point(from, root)).at(-1);
  const isAll = parent
    ? from === parent.start && to === parent.end
    : from === 0 && to === tx.state.doc.size(root);
  const hasText =
    !!parent &&
    (isInline(tx.state, parent.node) ||
      isTextblock(tx.state, parent.node.type));
  const fills = isAll && !hasText;
  replace(tx, from, to, root, fills ? [EMPTY] : []);
  return to - from - (fills ? 2 : 0);
}
/** Grows a range over an inline element whose whole content it covers, so that no empty one stays. */
function aroundInline(state: EditorState, range: Span): Span {
  const { root, ...edges } = ends(range);
  let { from, to } = edges;
  for (;;) {
    const a = chainAt(state, point(from, root)).at(-1);
    const b = chainAt(state, point(to, root)).at(-1);
    if (a && isInline(state, a.node) && from === a.start && to >= a.end) {
      from = a.at;
      if (to === a.end) to += 1;
    } else if (b && isInline(state, b.node) && to === b.end && from <= b.at) {
      to += 1;
    } else return span(from, to, root);
  }
}
/** Removes a range and joins what is left of the two blocks at its ends. Returns where the text on both sides meets. */
function cut(tx: Transaction, range: Span): number {
  const { from, to, root } = ends(aroundInline(tx.state, range));
  const a = chainAt(tx.state, point(from, root));
  const b = chainAt(tx.state, point(to, root));
  let shared = 0;
  while (a[shared] && a[shared]?.key === b[shared]?.key) shared += 1;
  if (shared === a.length && shared === b.length) {
    // A block that takes the place of all others gets the caret.
    const isFilled = empty(tx, from, to, root) < to - from;
    return isFilled ? from + 1 : from;
  }
  // From the right: the start of the last branch, then whole nodes, then the end of the first.
  let end = to;
  for (const { at, start } of b.slice(shared).reverse()) {
    if (end > start) replace(tx, start, end, root, []);
    end = at;
  }
  let start = from;
  const tails: Array<readonly [number, number]> = [];
  for (const frame of a.slice(shared).reverse()) {
    if (start < frame.end) tails.push([start, frame.end]);
    start = frame.end + 1;
  }
  if (start < end) replace(tx, start, end, root, []);
  let gone = 0;
  for (const [low, high] of tails.reverse()) {
    gone += empty(tx, low, high, root);
  }
  if (shared === a.length || shared === b.length) return from;
  const isApart = [...a.slice(shared), ...b.slice(shared)].some(
    ({ node }) => tx.state.schema.nodes[node.type]?.isolating
  );
  const left = textblockAt(tx.state, point(from, root));
  if (!left || isApart) return from;
  const gap = start - gone;
  const right = textblockAfter(tx.state, gap, root, true);
  if (right) fuse(tx, left, right);
  return from;
}
/** Joins two blocks of text. Neighbors are joined, and others give their content away. */
function fuse(tx: Transaction, left: Block, right: Block): void {
  if (left.key === right.key) return;
  if (right.at === left.end + 1) {
    fitContent(tx, right, left.node.type);
    tx.step({
      kind: 'join',
      at: point(right.at, right.root),
      depth: 1,
      props: {},
    });
  } else carry(tx, right, left);
}

let words: Intl.Segmenter | undefined;
let letters: Intl.Segmenter | undefined;
/** How far the next edge of a unit is from an offset. */
function reach(text: string, offset: number, unit: Unit, side: -1 | 1): number {
  if (unit === 'block') return side < 0 ? offset : text.length - offset;
  const isWord = unit === 'word';
  const seg = isWord
    ? (words ??= new Intl.Segmenter(undefined, { granularity: 'word' }))
    : (letters ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' }));
  // A letter is short, so a window keeps this independent of the length of the block.
  const width = isWord ? text.length : 64;
  const start = side < 0 ? Math.max(0, offset - width) : offset;
  const part = text.slice(start, side < 0 ? offset : offset + width);
  const parts = [...seg.segment(part)];
  if (side < 0) parts.reverse();
  let size = 0;
  for (const { segment, isWordLike } of parts) {
    size += segment.length;
    if (!isWord || isWordLike) break;
  }
  return size;
}
/** Moves a position over the edges of inline elements until text or an atom is next to it. */
function pastEdges(
  state: EditorState,
  { start, end, root }: Block,
  from: number,
  side: -1 | 1
): number {
  for (let pos = from; ; pos += side) {
    const near = childBeside(state, point(pos, root), side)?.node;
    const isEdge = near
      ? isElementNode(near) && !state.schema.nodes[near.type]?.void
      : side < 0
        ? pos > start
        : pos < end;
    if (!isEdge) return pos;
  }
}
/** Deletes the selection, or one unit next to the caret. */
export function deleteUnit(
  tx: Transaction,
  side: -1 | 1,
  unit: Unit = 'character'
): void {
  const { from, to, root } = ends(rangeIn(tx));
  if (from !== to) {
    deleteRange(tx);
    return;
  }
  const block = textblockAt(tx.state, point(from, root));
  if (!block) return;
  const text = innerText(tx.state, block);
  const at = pastEdges(tx.state, block, from, side);
  const size = reach(text, at - block.start, unit, side);
  if (size) deleteRange(tx, span(at, at + side * size, root));
  else merge(tx, block, side);
}

/** Leaves one empty paragraph when all of a root is selected. False when something in it is not. */
export function resetRoot(tx: Transaction): boolean {
  const { from, to, root } = ends(rangeIn(tx));
  const size = tx.state.doc.size(root);
  // Only the edges of the elements around a point can be on its outer side.
  const isEdge = (pos: number, outside: number) =>
    outside === chainAt(tx.state, point(pos, root)).length;
  if (from === to || !isEdge(from, from) || !isEdge(to, size - to)) {
    return false;
  }
  replace(tx, 0, size, root, [EMPTY]);
  select(tx, point(1, root));
  return true;
}
/** Joins a block of text with its neighbor, or takes it out of the wrapper that it starts. */
export function merge(tx: Transaction, block: Block, side: -1 | 1): void {
  const { state } = tx;
  const { root } = block;
  const edge = side < 0 ? block.at : block.end + 1;
  const near = side < 0 ? edge - 1 : edge;
  if (near < 0 || near >= state.doc.size(root)) return;
  const parent = chainAt(state, point(edge, root)).at(-1);
  if (parent && (side < 0 ? parent.start === edge : parent.end === edge)) {
    if (state.schema.nodes[parent.node.type]?.isolating) return;
    if (side < 0) lift(tx, block);
    else {
      const next = textblockAfter(state, edge, root);
      if (next) merge(tx, next, -1);
    }
    return;
  }
  const sibling = [...state.doc.nodes(span(near, near + 1, root))]
    .map(([key]) => elementOf(state, key))
    .find((each) => each && (side < 0 ? each.end + 1 : each.at) === edge);
  if (!sibling) return;
  const spec = state.schema.nodes[sibling.node.type];
  if (spec?.void || spec?.isolating) {
    select(tx, { kind: 'node', keys: [sibling.key] });
    return;
  }
  if (isTextblock(state, sibling.node.type)) {
    if (side < 0) fuse(tx, sibling, block);
    else fuse(tx, block, sibling);
    select(tx, point(side < 0 ? edge - 1 : block.end, root));
    return;
  }
  // The neighbor is a wrapper, so the content goes to its nearest block of text.
  if (side > 0) {
    const next = textblockAfter(state, edge, root);
    if (next) carry(tx, next, block);
    return;
  }
  const last = nearest(state, edge - 1, root, -1);
  if (last && last.at > sibling.at) carry(tx, block, last);
}
function textblockAfter(
  state: EditorState,
  pos: number,
  root: string | undefined,
  around = false
): Block | null {
  const size = state.doc.size(root);
  if (pos >= size) return null;
  for (const [key, at, node] of state.doc.nodes(span(pos, size, root))) {
    if ((!around && at.pos < pos) || !isElementNode(node)) continue;
    if (at.pos >= pos && state.schema.nodes[node.type]?.isolating) return null;
    if (isTextblock(state, node.type)) return elementOf(state, key);
  }
  return null;
}
/** Moves the content of one block of text to the end of another, and drops what is empty after that. */
function carry(tx: Transaction, source: Block, target: Block): void {
  fitContent(tx, source, target.node.type);
  // What comes before the other block can be shorter now.
  const from = elementOf(tx, source.key) ?? source;
  const into = elementOf(tx, target.key) ?? target;
  const { children } = from.node;
  const { root, end } = into;
  let shell: Pick<Block, 'at' | 'end'> = from;
  for (const parent of [...chainAt(tx.state, point(from.at, root))].reverse()) {
    if (parent.start !== shell.at || parent.end !== shell.end + 1) break;
    shell = parent;
  }
  const drop = () => replace(tx, shell.at, shell.end + 1, root, []);
  if (from.at > into.at) drop();
  if (from.start !== from.end) replace(tx, end, end, root, children);
  if (from.at <= into.at) drop();
  select(tx, point(end, root));
}

// ---- split and structure

/** Splits the block of text at the caret. `props` go to the new block. */
export function split(tx: Transaction, props: Props = {}, target?: Span): void {
  const { selection } = tx.state;
  if (!target && selection?.kind === 'node') {
    // Nothing is split when nodes are selected. A new block comes after them.
    const { to, root } = ends(covered(tx.state).at(-1) ?? rangeIn(tx));
    replace(tx, to, to, root, [EMPTY]);
    select(tx, point(to + 1, root));
    return;
  }
  if (!target) hollow(tx);
  const range = rangeIn(tx, target);
  let caret = range.anchor;
  if (!isCollapsed(range)) {
    deleteRange(tx, range);
    caret = rangeIn(tx).anchor;
  }
  if (!textblockAt(tx.state, caret)) tx.refuse('no-text-block');
  select(tx, point(cleave(tx, caret, props) + 2, caret.root));
}
/** The sibling blocks a range covers, at the depth where its ends have one parent. */
function cover(tx: Transaction, range: Span) {
  const { from, to, root } = ends(range);
  const blocks = (pos: number) =>
    chainAt(tx.state, point(pos, root)).filter(
      ({ node }) => !isInline(tx.state, node)
    );
  const a = blocks(from);
  const b = blocks(to);
  let depth = 0;
  while (
    depth < a.length - 1 &&
    depth < b.length - 1 &&
    a[depth]?.key === b[depth]?.key
  ) {
    depth += 1;
  }
  const first = a[depth];
  const last = b[depth];
  if (!first || !last) return tx.refuse('no-block');
  return { from: first.at, to: last.end + 1, root };
}
/** Puts blocks inside a new element. For an inline element it wraps the selected text. */
export function wrap(
  tx: Transaction,
  shell: Readonly<{ type: string }> & Props,
  target?: Span
): void {
  const element = { ...shell, children: [] } as ElementNode;
  const isExact =
    isInline(tx.state, element) ||
    (!target && (tx.state.selection?.kind === 'node' || !!cellsIn(tx.state)));
  onEach(tx, target, (range) => {
    // Selected nodes are what goes inside. A text range stands for the blocks around it.
    const { from, to, root } = isExact ? ends(range) : cover(tx, range);
    if (from === to) return;
    if (isInline(tx.state, element)) {
      unmark(tx, span(from, to, root), shell.type);
    }
    tx.step({ kind: 'wrap', range: span(from, to, root), shell: element });
  });
}
/** Removes the nearest element of a type and keeps its content. False when there is none. */
export function unwrap(
  tx: Transaction,
  type: string | NodeKey,
  target?: Span
): boolean {
  const shell =
    elementOf(tx, type as NodeKey) ??
    chainAt(tx.state, rangeIn(tx, target).anchor).findLast(
      ({ node }) => node.type === type
    );
  if (!shell) return false;
  const { children: _, ...head } = shell.node;
  tx.step({
    kind: 'unwrap',
    range: span(shell.at, shell.end + 1, shell.root),
    shell: { ...head, children: [] } as ElementNode,
  });
  return true;
}
/** Moves a block out of its parent. The parent is split when the block is in the middle of it. */
export function lift(tx: Transaction, block: Block): void {
  const { root } = block;
  const parent = chainAt(tx.state, point(block.at, root)).at(-1);
  if (!parent) return;
  if (parent.start === block.at && parent.end === block.end + 1) {
    unwrap(tx, parent.key);
    return;
  }
  const range = span(block.at, block.end + 1, root);
  if (parent.start === block.at) {
    tx.step({ kind: 'move', range, to: point(parent.at, root) });
    return;
  }
  if (parent.end !== block.end + 1) {
    const at = point(block.end + 1, root);
    tx.step({ kind: 'split', at, depth: 1, props: {} });
  }
  tx.step({ kind: 'move', range, to: point(block.end + 2, root) });
}
/** Moves a node to a point. */
export function move(tx: Transaction, key: NodeKey, to: Point): void {
  const { at, value } = tx.state.doc.node(key) ?? tx.refuse('missing-node');
  const from = at.pos;
  const end = from + widthOf(tx.state, value);
  if (to.pos >= from && to.pos <= end && to.root === at.root) return;
  if (isInline(tx.state, value)) {
    // The kernel moves whole blocks only, so inline content is taken out and put back.
    const { id: _, ...node } = value;
    replace(tx, from, end, at.root, []);
    const passed = to.root === at.root && to.pos > from ? end - from : 0;
    const pos = to.pos - passed;
    replace(tx, pos, pos, to.root, [node]);
    return;
  }
  tx.step({ kind: 'move', range: span(from, end, at.root), to });
}
/** Deletes a node. */
export function removeNode(tx: Transaction, key: NodeKey): void {
  const { at, value } = tx.state.doc.node(key) ?? tx.refuse('missing-node');
  const end = at.pos + widthOf(tx.state, value);
  empty(tx, at.pos, end, at.root);
}
