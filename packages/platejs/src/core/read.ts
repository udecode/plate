import {
  elementAt,
  isTextblock as readTextblock,
  point,
  rangeOf,
  sliceOf,
  textblockAt,
  widthOf,
} from '../kernel/model/slice';
import { facet } from './facet';
import { contributionFacet, gridFacet, plainTextFacet } from './facets';
import { type Reader, stateOf } from './reader';
import { selectionRoot } from './tree-selection';
import {
  type Block,
  type Doc,
  type DocumentJSON,
  type EditorState,
  type ElementNode,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  type Point,
  type Props,
  type Receipt,
  type Selection,
  type Span,
  type TextNode,
} from './types';

export { point, rangeOf, sliceOf, textblockAt, widthOf };

const textblocks =
  /*#__PURE__*/
  new WeakMap<EditorState['schema'], Map<string, boolean>>();
/** Whether elements of a type hold text. An inline element is none, though it may hold text. */
export function isTextblock(state: EditorState, type: string): boolean {
  let known = textblocks.get(state.schema);
  if (!known) textblocks.set(state.schema, (known = new Map()));
  let is = known.get(type);
  if (is === undefined) known.set(type, (is = readTextblock(state, type)));
  return is;
}

/** Creates a document range span between `from` and `to` in an optional named root. */
export const span = (from: number, to = from, root?: string): Span => ({
  anchor: point(from, root),
  focus: point(to, root, from === to ? 1 : -1),
});
/** A range as two positions in order. */
export const ends = (range: Span) => ({
  from: Math.min(range.anchor.pos, range.focus.pos),
  to: Math.max(range.anchor.pos, range.focus.pos),
  root: selectionRoot(range),
});
/** Returns whether a range span starts and ends at the same position. */
export const isCollapsed = ({ anchor, focus }: Span): boolean =>
  anchor.pos === focus.pos;

/** Whether a commit changed the document, and not only the selection or the marks for the next text. */
export const hasEdits = ({ changes }: Receipt): boolean =>
  // Without changes, a checkpoint of the room replaced the document.
  !changes.length ||
  changes.some(({ steps }) => steps.some(({ kind }) => kind !== 'selection'));
/** Reads the current selection from `reader`, or `null` when unselected. */
export const selectionOf = (reader: Reader): Selection | null =>
  stateOf(reader).selection;
/** The whole document as JSON. It builds all of it, so call it to save or to export and not on each change. */
export const valueOf = (reader: Reader): DocumentJSON => {
  const state = stateOf(reader);
  let value = state.doc.toJSON();
  for (const { id, value: run } of facet(state, contributionFacet)) {
    if (id === 'core.exportValue' && typeof run === 'function') {
      value = (
        run as (state: EditorState, value: DocumentJSON) => DocumentJSON
      )(state, value);
    }
  }
  return value;
};
export const widthOfAll = (
  state: EditorState,
  nodes: readonly NodeJSON[]
): number => nodes.reduce((sum, node) => sum + widthOf(state, node), 0);
/** Returns whether `node` is a text node or an element declared inline in `state.schema`. */
export const isInline = (state: EditorState, node: NodeJSON): boolean =>
  !isElementNode(node) || !!state.schema.nodes[node.type]?.inline;
/** Whether elements of a type hold text and nothing else, such as a block of code. */
export const isTextOnly = ({ schema }: EditorState, type: string): boolean =>
  /^\W*text\W*$/.test(schema.nodes[type]?.content ?? '');
/** Whether text in elements of a type can have a mark. */
export const allowsMark = (
  { schema }: EditorState,
  type: string,
  name: string
): boolean => schema.nodes[type]?.allowMarks?.includes(name) ?? true;

/** Whether text at a point can have a mark. The inline elements around it have a say, and so has the block of text. */
export function canMark(state: EditorState, name: string, at: Point): boolean {
  for (const { key } of [...state.doc.resolve(at)].reverse()) {
    const node = state.doc.node(key)?.value;
    if (!node || !isElementNode(node)) continue;
    if (!allowsMark(state, node.type, name)) return false;
    if (!isInline(state, node)) break;
  }
  return true;
}

/** The node of a key, or null when it is gone. */
export const nodeOf = (reader: Reader, key: NodeKey): NodeJSON | null =>
  stateOf(reader).doc.node(key)?.value ?? null;
/** The key of the element with an id. */
export const byId = (
  reader: Reader,
  id: string,
  root?: string
): NodeKey | null => stateOf(reader).doc.byId(id, root);

/** The element of a key with its place. */
export const elementOf = (reader: Reader, key: NodeKey): Block | null =>
  elementAt(stateOf(reader), key);
/** The elements around a point, the outermost first. */
export function chainAt(reader: Reader, at: Point): readonly Block[] {
  const state = stateOf(reader);
  return state.doc
    .resolve(at)
    .flatMap(({ key }) => elementAt(state, key) ?? []);
}
/**
 * The node next to a point on one side, or null at the edge of what is around it. A letter can take two positions, and
 * the kernel refuses the place in between, so this never looks one position ahead.
 */
export function childBeside(
  state: EditorState,
  at: Point,
  side: -1 | 1
): { at: number; node: NodeJSON } | null {
  const { pos, root } = at;
  const parent = chainAt(state, at).at(-1);
  if (parent) {
    let { start } = parent;
    for (const node of parent.node.children) {
      const end = start + widthOf(state, node);
      if (side < 0 ? pos <= end : pos < end) {
        return (side < 0 ? pos > start : pos >= start)
          ? { at: start, node }
          : null;
      }
      start = end;
    }
    return null;
  }
  // The blocks of a whole document can be many, and between them are no letters.
  const low = side < 0 ? pos - 1 : pos;
  if (low < 0 || low >= state.doc.size(root)) return null;
  const [first] = state.doc.nodes(span(low, low + 1, root));
  return first ? { at: first[1].pos, node: first[2] } : null;
}
/** The block of text around a point, of a key, or at the focus of the selection. */
export function blockOf(reader: Reader, at?: Point | NodeKey): Block | null {
  const state = stateOf(reader);
  if (typeof at === 'string') {
    const hit = state.doc.node(at);
    if (!hit) return null;
    if (isElementNode(hit.value) && !isInline(state, hit.value)) {
      return elementOf(state, at);
    }
    return textblockAt(state, hit.at);
  }
  if (at) return textblockAt(state, at);
  const { selection } = state;
  const range = rangeOf(selection);
  if (range) return textblockAt(state, range.focus);
  const [key] = selection?.kind === 'node' ? selection.keys : [];
  return key ? blockOf(state, key) : null;
}
/** Reads the blocks of text that a range touches one by one, so whoever stops early leaves the rest unread. */
function* walkBlocks(
  state: EditorState,
  range: Span
): Generator<Block, undefined> {
  const { from, to, root } = ends(range);
  const first = textblockAt(state, point(from, root));
  if (first) yield first;
  const nodes = state.doc.nodes(span(from, to, root))[Symbol.iterator]();
  for (let step = nodes.next(); !step.done;) {
    const [key, { pos: at }, node] = step.value;
    const isBlock = isElementNode(node) && isTextblock(state, node.type);
    if (isBlock && key !== first?.key) {
      const end = at + widthOf(state, node) - 1;
      yield { key, at, start: at + 1, end, root, node };
    }
    // Text alone holds no further blocks.
    step = nodes.next(isBlock && !node.children.some(isElementNode));
  }
  return undefined;
}
const wholeOf = ({ doc }: EditorState, root?: string): Span =>
  span(0, doc.size(root), root);
/** The blocks of text that a range touches, in document order. */
export const textblocksIn = (state: EditorState, range: Span): Block[] => [
  ...walkBlocks(state, range),
];
/** The blocks of text in a range, or in everything that is selected. */
export function blocksIn(reader: Reader, range?: Span): readonly Block[] {
  const state = stateOf(reader);
  return (range ? [range] : covered(state)).flatMap((each) =>
    textblocksIn(state, each)
  );
}
/**
 * Calls `fn` with each block of text and its index, in document order, until `fn` returns false. `within` is a range, or
 * the name of a root for all of it. Without one it is the whole main document.
 */
export function visitBlocks(
  reader: Reader,
  within: Span | string | undefined,
  fn: (block: Block, index: number) => unknown
): void {
  const state = stateOf(reader);
  const range = typeof within === 'object' ? within : wholeOf(state, within);
  let index = 0;
  for (const block of walkBlocks(state, range)) {
    if (fn(block, index) === false) return;
    index += 1;
  }
}
/** The first block of text of the document or of a root, or null when it has none. */
export function firstBlock(reader: Reader, root?: string): Block | null {
  const state = stateOf(reader);
  return walkBlocks(state, wholeOf(state, root)).next().value ?? null;
}
/** The last block of text of the document or of a root, or null when it has none. */
export function lastBlock(reader: Reader, root?: string): Block | null {
  const state = stateOf(reader);
  /** The last block of text in a node that ends at a position. */
  const lastIn = (node: NodeJSON, end: number): Block | null => {
    if (!isElementNode(node) || state.schema.nodes[node.type]?.void) {
      return null;
    }
    let pos = end - 1;
    for (const child of node.children.toReversed()) {
      const found = lastIn(child, pos);
      if (found) return found;
      pos -= widthOf(state, child);
    }
    return isTextblock(state, node.type)
      ? textblockAt(state, point(end - 1, root))
      : null;
  };
  let end = state.doc.size(root);
  for (;;) {
    const beside = childBeside(state, point(end, root), -1);
    if (!beside) return null;
    const found = lastIn(beside.node, end);
    if (found) return found;
    end = beside.at;
  }
}
/** The nodes next to a block in the same parent, the closest first. */
function* nodesBeside(
  state: EditorState,
  { at, end, root }: Block,
  side: -1 | 1
): Generator<{ at: number; node: NodeJSON }, undefined> {
  const parent = chainAt(state, point(at, root)).at(-1);
  if (parent) {
    let pos = parent.start;
    const places = parent.node.children.map((node) => {
      const place = { at: pos, node };
      pos += widthOf(state, node);
      return place;
    });
    yield* side < 0
      ? places.filter((each) => each.at < at).reverse()
      : places.filter((each) => each.at > end);
    return undefined;
  }
  let pos = side < 0 ? at : end + 1;
  for (;;) {
    const beside = childBeside(state, point(pos, root), side);
    if (!beside) return undefined;
    yield beside;
    pos = side < 0 ? beside.at : beside.at + widthOf(state, beside.node);
  }
}
/** The blocks of text next to a block of text in the same parent, the closest first. Any other block has none. */
export function* siblingBlocks(
  state: EditorState,
  block: Block,
  side: -1 | 1
): Generator<Block, undefined> {
  if (!isTextblock(state, block.node.type)) return undefined;
  for (const { at, node } of nodesBeside(state, block, side)) {
    if (!isElementNode(node) || !isTextblock(state, node.type)) continue;
    const found = textblockAt(state, point(at + 1, block.root));
    if (found) yield found;
  }
  return undefined;
}
/** The block of text of a key, or null when the key has another node or none. */
export function textblockOf(reader: Reader, key: NodeKey): Block | null {
  const state = stateOf(reader);
  const block = elementAt(state, key);
  return block && isTextblock(state, block.node.type) ? block : null;
}
/**
 * The blocks of text of the whole document or of a root. It visits all of them, so nothing that runs for each edit
 * should call it. `firstBlock` and `lastBlock` read one end, `blocksIn` reads a range, and `visitBlocks` goes through all
 * of them without a list.
 */
export const allBlocks = (reader: Reader, root?: string): readonly Block[] =>
  blocksIn(reader, wholeOf(stateOf(reader), root));

/** The text of a node, of a range, or of the block with the selection. Blocks are lines. */
export function textOf(reader: Reader, target?: NodeKey | Span): string {
  const state = stateOf(reader);
  if (target && typeof target === 'object') {
    const { from, to } = ends(target);
    let text = '';
    let end: number | null = null;
    for (const block of textblocksIn(state, target)) {
      if (end !== null) text += '\n';
      ({ end } = block);
      const range = span(
        Math.max(from, block.start),
        Math.min(to, block.end),
        block.root
      );
      for (const run of runsIn(state.doc, range)) text += run.text;
    }
    return text;
  }
  const node = target ? nodeOf(state, target) : blockOf(state)?.node;
  return node ? plainText(state, node) : '';
}
/** The text in a node, with a line for each block. */
export function plainText(state: EditorState, node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  const rule = facet(state, plainTextFacet).get(node.type);
  if (rule) return rule.encode({ node, state });
  const { children = [] } = node;
  const isLines = children.some((child) => !isInline(state, child));
  return children
    .map((child) => plainText(state, child))
    .join(isLines ? '\n' : '');
}
/** Content as one character for each position, so that offsets in it are positions. */
export function flatText(state: EditorState, node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  if (state.schema.nodes[node.type]?.void) return '\uFFFC';
  let text = '\uFFFC';
  for (const child of node.children ?? []) text += flatText(state, child);
  return `${text}\uFFFC`;
}
/** Flat inner text of a block excluding its outer open/close wrapper markers. */
export const innerText = (state: EditorState, block: Block): string =>
  flatText(state, block.node).slice(1, -1);

const marksOf = ({ text: _, ...marks }: NodeJSON) => marks as Props;
/** Runs of text in a range, cut to it, with their marks. */
export function* runsIn(
  doc: Doc,
  range: Span
): Generator<{ from: number; to: number; text: string; marks: Props }> {
  const { from, to } = ends(range);
  for (const [, at, node] of doc.nodes(range)) {
    if (isElementNode(node)) continue;
    const { text } = node;
    const start = Math.max(from, at.pos);
    const end = Math.min(to, at.pos + text.length);
    if (start < end) {
      yield {
        from: start,
        to: end,
        text: text.slice(start - at.pos, end - at.pos),
        marks: marksOf(node),
      };
    }
  }
}
/**
 * The runs of text in some ranges, with the value of one mark and whether each can have it. The inline elements around
 * a text have a say, and so has its block.
 */
export function inkIn(
  state: EditorState,
  name: string,
  ranges: readonly Span[]
): Array<{
  from: number;
  to: number;
  root: string | undefined;
  old: Json | undefined;
  isAllowed: boolean;
}> {
  const runs: ReturnType<typeof inkIn> = [];
  for (const range of ranges) {
    const { from, to, root } = ends(range);
    const visit = (node: NodeJSON, at: number, isAllowed: boolean): number => {
      const end = at + widthOf(state, node);
      const low = Math.max(from, at);
      const high = Math.min(to, end);
      if (low >= high) return end;
      if (!isElementNode(node)) {
        const old = marksOf(node)[name];
        runs.push({ from: low, to: high, root, old, isAllowed });
      } else if (!state.schema.nodes[node.type]?.void) {
        const isOwn =
          (isAllowed || !isInline(state, node)) &&
          allowsMark(state, node.type, name);
        let next = at + 1;
        for (const child of node.children) next = visit(child, next, isOwn);
      }
      return end;
    };
    for (const { node, pos } of state.doc.blocks(range)) visit(node, pos, true);
  }
  return runs;
}
/** Whether all of these runs that can have the mark have it, and at least one does. */
export const isInked = (runs: ReturnType<typeof inkIn>): boolean =>
  runs.some(({ old }) => old !== undefined) &&
  runs.every(({ old, isAllowed }) => old !== undefined || !isAllowed);
/** The texts of a block and of the inline elements in it, with their places from the start of its content. */
export function* textsIn(
  state: EditorState,
  block: NodeJSON,
  start = 0
): Generator<readonly [at: number, node: TextNode]> {
  let at = start;
  for (const node of block.children ?? []) {
    if (!isElementNode(node)) yield [at, node];
    else if (isInline(state, node) && !state.schema.nodes[node.type]?.void) {
      yield* textsIn(state, node, at + 1);
    }
    at += widthOf(state, node);
  }
}
/** Cuts a range into its part of each block of text. The places count from the start of the content of that. */
export function* cutRange(
  state: EditorState,
  range: Span
): Generator<readonly [block: NodeKey, from: number, to: number]> {
  const { from, to } = ends(range);
  for (const { end, key, start } of walkBlocks(state, range)) {
    if (from < to && from < end && start < to) {
      yield [key, Math.max(from - start, 0), Math.min(to, end) - start];
    }
  }
}
export const hasAny = (props: Props): boolean => Object.keys(props).length > 0;
/** The marks that text typed at a point gets: those on its left, or on its right at the start of a block. */
export function marksAt(state: EditorState, at: Point): Props {
  const beside = (side: -1 | 1) => {
    const node = childBeside(state, at, side)?.node;
    return node && !isElementNode(node) ? marksOf(node) : null;
  };
  const base = beside(-1) ?? beside(1) ?? {};
  if (!hasAny(state.storedMarks)) return base;
  // A stored null removes an inherited mark.
  return Object.fromEntries(
    Object.entries({ ...base, ...state.storedMarks }).filter(
      ([, value]) => value !== null
    )
  );
}

/** The content of the selected cells, when there is more than one. */
export const cellsIn = (state: EditorState): readonly Span[] | null =>
  state.selection?.kind === 'grid'
    ? (facet(state, gridFacet)?.cells(state) ?? null)
    : null;
/** What the selection covers, in document order. Nodes between two selected ones are no part of it. */
export function covered(state: EditorState): Span[] {
  const { selection, doc } = state;
  const cells = cellsIn(state);
  if (cells) return [...cells];
  const range = rangeOf(selection);
  if (range) return [range];
  const out: Array<ReturnType<typeof ends>> = [];
  const found = (selection?.kind === 'node' ? selection.keys : [])
    .flatMap((key) => doc.node(key) ?? [])
    .map(({ at, value }) => ({
      root: at.root,
      from: at.pos,
      to: at.pos + widthOf(state, value),
    }))
    .sort((a, b) =>
      a.root === b.root
        ? a.from - b.from || b.to - a.to
        : (a.root ?? '') < (b.root ?? '')
          ? -1
          : 1
    );
  for (const each of found) {
    const last = out.at(-1);
    if (!last || last.root !== each.root || each.from > last.to) out.push(each);
    else last.to = Math.max(last.to, each.to);
  }
  return out.map(({ from, to, root }) => span(from, to, root));
}

/** The nearest element around a point, or around the selection, that passes a test. */
export function findAbove(
  reader: Reader,
  match: string | ((node: ElementNode) => boolean),
  at?: Point
): Block | null {
  const state = stateOf(reader);
  const from = at ?? rangeOf(state.selection)?.anchor;
  if (!from) return null;
  const test =
    typeof match === 'string'
      ? ({ type }: ElementNode) => type === match
      : match;
  return chainAt(state, from).findLast(({ node }) => test(node)) ?? null;
}
