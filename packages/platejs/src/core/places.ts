import { anchorIdOf, quoteIn } from './anchors';
import type { Editor } from './editor';
import { blocksIn, ends, innerText, span, visitBlocks } from './read';
import { type Reader, sessionOf, stateOf } from './reader';
import type { Anchor, Block, EditorState, Span } from './types';
import { visitIn } from './visits';

/** Where one run of text begins and ends, and what it says. Both ends of a place without text are the same. */
type SavedPart = Readonly<{
  end: Readonly<{ elementId: string; offset: number }>;
  quote: Readonly<{ exact: string; prefix?: string; suffix?: string }>;
  start: Readonly<{ elementId: string; offset: number }>;
}>;
/** Where some text is, in a form that can be stored outside of the document. */
export type SavedPlace = SavedPart &
  Readonly<{
    /** Names of the letters, in the document that they come from. */
    docAnchor: Anchor;
    /** The parts after the first one, when something else stands between them. */
    more?: readonly SavedPart[];
    root?: string;
    /** The only copy of the document that `docAnchor` is good in. Every copy of a room has the same names. */
    visit?: string;
  }>;
/** How many parts a place can have. The names of the letters still find those after that. */
export const MAX_PARTS = 256;

/** The text of some ranges, with a line for each block. */
export const textInSpans = (
  reader: Reader,
  ranges: readonly Span[]
): string => {
  const state = stateOf(reader);
  const lines: string[] = [];
  let last: unknown;
  for (const range of ranges) {
    const { from, root, to } = ends(range);
    if (from === to) continue;
    visitBlocks(state, span(from, to, root), (block) => {
      const { key, start } = block;
      const text = innerText(state, block).slice(
        Math.max(0, from - start),
        Math.max(0, to - start)
      );
      if (!text) return;
      if (key === last) lines[lines.length - 1] += text;
      else lines.push(text);
      last = key;
    });
  }
  return lines.join('\n');
};

/** One anchor for all letters that some name. Those that follow each other stay one run, and a place without text has none. */
export function joinAnchors(anchors: readonly Anchor[]): Anchor {
  type Run = [writer: string, at: number, size: number];
  const all = anchors.map(
    ({ encoded }) => JSON.parse(encoded) as { runs?: Run[] }
  );
  const first = all.findIndex(({ runs }) => runs);
  if (anchors.length < 2 || first === -1) return anchors[0];
  const runs: Run[] = [];
  for (const run of all.flatMap((each) => each.runs ?? [])) {
    const last = runs.find(
      ([writer, at, size]) => writer === run[0] && at + size === run[1]
    );
    if (last) last[2] += run[2];
    else runs.push(run);
  }
  return {
    ...anchors[first],
    encoded: JSON.stringify({ ...all[first], runs }),
  };
}

/** Cuts a range to the text of the blocks in it, as an anchor also names where a block begins and ends. */
function trim(
  blocks: readonly Block[],
  { from, root, to }: ReturnType<typeof ends>
): Span | null {
  const start = Math.max(from, blocks[0]?.start ?? to);
  const end = Math.min(to, blocks.at(-1)?.end ?? from);
  return start < end || (blocks.length && from === to)
    ? span(start, end, root)
    : null;
}
/** A range from its first letter to its last one. Null when it holds no text. A place without text has to be in a block. */
export const inText = (state: EditorState, range: Span): Span | null =>
  trim(blocksIn(state, range), ends(range));
function partOf(state: EditorState, range: Span): SavedPart | null {
  const blocks = blocksIn(state, range);
  const at = trim(blocks, ends(range));
  const last = blocks.at(-1);
  if (!at || !last) return null;
  const { from, to } = ends(at);
  const endAt = (block: Block, pos: number) => ({
    elementId: anchorIdOf(state, block),
    offset: pos - block.start,
  });
  const { exact, prefix, suffix } = quoteIn(state, blocks, from, to);
  return {
    end: endAt(last, to),
    quote: exact
      ? { exact, ...(prefix && { prefix }), ...(suffix && { suffix }) }
      : { exact: textInSpans(state, [at]) },
    start: endAt(blocks[0], from),
  };
}
/**
 * Saves the place of some text, which can be in parts. The names of its letters find it in the same document, whatever
 * others do there. In a copy of the text that has other names, the block and the quote of each part do. `docAnchor` names
 * the letters when that is not all of the range.
 */
export function savePlace(
  editor: Editor,
  ranges: readonly Span[],
  docAnchor?: Anchor
): SavedPlace | null {
  const { state } = editor;
  const all = ranges.flatMap((range) => partOf(state, range) ?? []);
  const texts = all.filter(({ quote }) => quote.exact);
  const [first, ...more] = (texts.length ? texts : all).slice(0, MAX_PARTS);
  if (!first) return null;
  const names =
    docAnchor ?? joinAnchors(ranges.map((each) => state.doc.anchor(each)));
  const visit = visitIn(sessionOf(editor), names);
  return {
    ...first,
    docAnchor: names,
    ...(more.length && { more }),
    ...(names.root && { root: names.root }),
    ...(visit && { visit }),
  };
}
