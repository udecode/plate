import {
  blocksIn,
  byId,
  ends,
  innerText,
  point,
  span,
  textblockOf,
  visitBlocks,
} from './read';
import { type Reader, stateOf } from './reader';
import { recall } from './recall';
import type { Block, Doc, EditorState, NodeKey, Span } from './types';

/** A quote of the document that can be found again in another version of it, or after an export. */
export interface TextQuoteAnchor {
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  /** The position where the quote began, to choose between equal ones. */
  readonly hint?: number;
  readonly root?: string;
}
/** Result of relocating a text-quote anchor against an updated document. */
export type RelocatedTextQuote =
  | Readonly<{
      status: 'exact' | 'fuzzy';
      range: Span;
      /** From 0 to 1. */
      confidence: number;
    }>
  | Readonly<{ status: 'ambiguous' | 'orphaned' }>;

interface Flat {
  readonly text: string;
  /** The position of an offset. An offset between two blocks belongs to the one that `side` points at. */
  readonly at: (offset: number, side: -1 | 1) => number;
  readonly offsetOf: (pos: number) => number;
}
/** The text of a root in one string, without anything between blocks. */
function flatten(reader: Reader, root?: string): Flat {
  const state = stateOf(reader);
  const spans: Array<{ start: number; end: number; pos: number }> = [];
  let text = '';
  visitBlocks(state, span(0, state.doc.size(root), root), (block) => {
    const line = innerText(state, block);
    let from = 0;
    // Edges of inline elements and atoms take a position but are no text.
    for (const part of line.split('\uFFFC')) {
      if (part) {
        const start = text.length;
        spans.push({
          start,
          end: start + part.length,
          pos: block.start + from,
        });
        text += part;
      }
      from += part.length + 1;
    }
  });
  return {
    text,
    at: (offset, side) => {
      const hit =
        side > 0
          ? spans.find(({ end }) => offset < end)
          : spans.findLast(({ start }) => offset > start);
      const near = hit ?? spans.at(side > 0 ? -1 : 0);
      return near ? near.pos + offset - near.start : 0;
    },
    offsetOf(pos) {
      const hit = spans.findLast((each) => each.pos <= pos);
      return hit ? Math.min(hit.end, hit.start + pos - hit.pos) : 0;
    },
  };
}

/** The id that a block has of its own, or null. */
export const idOf = ({ node: { id } }: Block): string | null =>
  typeof id === 'string' && id.length > 0 ? id : null;
const places =
  /*#__PURE__*/
  new WeakMap<Doc, Map<string, ReadonlyMap<NodeKey, number>>>();
/** The blocks of text of a root by key, in their order. One walk serves every anchor of a version of the document. */
const placesIn = (state: EditorState, root = '') =>
  recall(
    recall(places, state.doc, () => new Map()),
    root,
    () => {
      const found = new Map<NodeKey, number>();
      const own = root || undefined;
      visitBlocks(
        state,
        span(0, state.doc.size(own), own),
        ({ key }, index) => {
          found.set(key, index);
        }
      );
      return found;
    }
  );
/** What a saved anchor calls a block: its own id, or its place among the blocks of its root when it has none. */
export const anchorIdOf = (state: EditorState, block: Block): string =>
  idOf(block) ?? `block:${placesIn(state, block.root).get(block.key) ?? 0}`;
/** The block of text that a saved anchor names. */
export function blockOfAnchorId(
  state: EditorState,
  id: string,
  root?: string
): Block | null {
  const key = byId(state, id, root);
  const block = key && textblockOf(state, key);
  if (block || !id.startsWith('block:')) return block || null;
  const [other] =
    [...placesIn(state, root)].find(([, at]) => `block:${at}` === id) ?? [];
  const found = other ? textblockOf(state, other) : null;
  return found && idOf(found) === null ? found : null;
}

/** What some blocks say from one position to another, and around that. Edges of inline elements and atoms are no text. */
export function quoteIn(
  state: EditorState,
  blocks: readonly Block[],
  from: number,
  to: number,
  contextLength = 32
): Pick<TextQuoteAnchor, 'exact' | 'prefix' | 'suffix'> {
  const textIn = (block: Block | undefined, start: number, end: number) => {
    if (!block) return '';
    const [a, b] = [start, end].map((pos) => Math.max(0, pos - block.start));
    return innerText(state, block).slice(a, b).replaceAll('\uFFFC', '');
  };
  const before = textIn(blocks[0], 0, from);
  return {
    exact: blocks.map((block) => textIn(block, from, to)).join(''),
    prefix: before.slice(Math.max(0, before.length - contextLength)),
    suffix: textIn(blocks.at(-1), to, 1 / 0).slice(0, contextLength),
  };
}
/** Quotes a range with some text around it. None of that is from another block, which a reader of the quote may not see. */
export function captureTextQuoteAnchor(
  reader: Reader,
  range: Span,
  { contextLength }: Readonly<{ contextLength?: number }> = {}
): TextQuoteAnchor | null {
  const { from, to, root } = ends(range);
  const state = stateOf(reader);
  const blocks = blocksIn(state, span(from, to, root));
  const quote = quoteIn(state, blocks, from, to, contextLength);
  return quote.exact
    ? { ...quote, hint: from, ...(root !== undefined && { root }) }
    : null;
}

/** How well the text around a place agrees with an anchor. */
function context(
  text: string,
  start: number,
  end: number,
  { prefix, suffix, hint }: TextQuoteAnchor
) {
  const has = (part: string, at: number) =>
    part !== '' && at >= 0 && text.startsWith(part, at);
  const near = prefix.slice(-8);
  const afterNear = suffix.slice(0, 8);
  const before = has(prefix, start - prefix.length)
    ? 2
    : Number(has(near, start - near.length));
  const after = has(suffix, end) ? 2 : Number(has(afterNear, end));
  const around =
    (before === 2 ? prefix.length : before && near.length) +
    (after === 2 ? suffix.length : after && afterNear.length);
  return {
    around,
    score:
      before +
      after +
      (hint === undefined ? 0 : 1 / (1 + Math.abs(start - hint))),
  };
}
interface Hit {
  readonly start: number;
  readonly end: number;
  readonly errors: number;
  readonly score: number;
}
const isBetter = (a: Hit, b: Hit) =>
  a.errors < b.errors || (a.errors === b.errors && a.score > b.score);
/** Work that a search for a changed quote may do. A longer text is searched around the hint. */
const MAX_CELLS = 4_000_000;
const cell = (row: Int32Array, at: number): number => row[at] ?? 0;
/** The best places where a quote stands with a few changes, by the edit distance to every end in the text. */
function fuzzy(
  text: string,
  anchor: TextQuoteAnchor,
  limit: number,
  minContext: number
): readonly Hit[] {
  const { exact, hint = 0 } = anchor;
  const size = exact.length;
  const reach = Math.floor(MAX_CELLS / size / 2);
  const from = Math.max(0, hint - reach);
  const to = Math.min(text.length, hint + reach);
  // Each column holds the distance of the quote up to a letter, and where such a match starts.
  let cost = Int32Array.from({ length: size + 1 }, (_, i) => i);
  let origin = new Int32Array(size + 1).fill(from);
  let nextCost = new Int32Array(size + 1);
  let nextOrigin = new Int32Array(size + 1);
  const hits: Hit[] = [];
  for (let j = from + 1; j <= to; j += 1) {
    nextCost[0] = 0;
    nextOrigin[0] = j;
    const letter = text[j - 1];
    for (let i = 1; i <= size; i += 1) {
      const swap = cell(cost, i - 1) + (exact[i - 1] === letter ? 0 : 1);
      const skip = cell(nextCost, i - 1) + 1;
      const extra = cell(cost, i) + 1;
      const best = Math.min(swap, skip, extra);
      nextCost[i] = best;
      nextOrigin[i] =
        best === swap
          ? cell(origin, i - 1)
          : best === skip
            ? cell(nextOrigin, i - 1)
            : cell(origin, i);
    }
    const errors = cell(nextCost, size);
    const start = cell(nextOrigin, size);
    if (errors <= limit && start < j) {
      const { around, score } = context(text, start, j, anchor);
      if (around >= minContext) {
        const hit = { start, end: j, errors, score };
        const last = hits.at(-1);
        if (!last || start >= last.end) hits.push(hit);
        else if (isBetter(hit, last)) hits[hits.length - 1] = hit;
      }
    }
    [cost, nextCost, origin, nextOrigin] = [nextCost, cost, nextOrigin, origin];
  }
  return hits;
}

/** Finds a quote again. Text that has changed a little still counts, up to `maxErrorRatio` of its length. */
export function relocateTextQuoteAnchor(
  reader: Reader,
  quote: TextQuoteAnchor,
  { maxErrorRatio = 0.25 }: Readonly<{ maxErrorRatio?: number }> = {}
): RelocatedTextQuote {
  const { exact, root } = quote;
  if (!exact) return { status: 'orphaned' };
  const { text, at, offsetOf } = flatten(reader, root);
  const { hint } = quote;
  const anchor =
    hint === undefined ? quote : { ...quote, hint: offsetOf(hint) };
  let hits: Hit[] = [];
  for (let i = text.indexOf(exact); i >= 0; i = text.indexOf(exact, i + 1)) {
    const end = i + exact.length;
    const { score } = context(text, i, end, anchor);
    hits.push({ start: i, end, errors: 0, score });
  }
  const isExact = hits.length > 0;
  const limit = Math.floor(exact.length * maxErrorRatio);
  const minContext = Math.min(2, quote.prefix.length + quote.suffix.length);
  if (!isExact && limit > 0) hits = [...fuzzy(text, anchor, limit, minContext)];
  const [first] = hits;
  if (!first) return { status: 'orphaned' };
  const best = hits.reduce((a, b) => (isBetter(b, a) ? b : a), first);
  const isTied = hits.some((hit) => hit !== best && !isBetter(best, hit));
  if (isTied || (hits.length > 1 && best.score < 1 && !best.errors)) {
    return { status: 'ambiguous' };
  }
  return {
    status: isExact ? 'exact' : 'fuzzy',
    range: {
      anchor: point(at(best.start, 1), root),
      focus: point(at(best.end, -1), root, -1),
    },
    confidence:
      (1 - best.errors / exact.length) *
      (hits.length > 1 ? Math.min(1, best.score / 5) : 1),
  };
}
