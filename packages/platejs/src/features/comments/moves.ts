// Text that somebody cuts and pastes gets new names, so its comments have to be told where it went. The clipboard holds
// only a number that means nothing elsewhere. Which comments were on the text stays in this editor.
import {
  type Anchor,
  blocksIn,
  type Editor,
  ends,
  innerText,
  rangeOf,
  type Receipt,
  selectionOf,
  span,
  type Span,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { joinAnchors, textInSpans } from '../../core/places';

/** The type of the number on the clipboard. */
export const CUT_FORMAT = 'application/x-comment-cut';
const MAX_AGE = 60_000;

type Spot = readonly [from: number, to: number];
/** Some text on its way from one place to another. */
interface Claim {
  readonly expires: number;
  readonly nonce: string;
  readonly source: Anchor;
  readonly text: string;
  readonly threads: ReadonlyArray<
    Readonly<{
      id: string;
      /** From where to where in `text`. */
      inside: readonly Spot[];
      /** What stays where it is. */
      outside: readonly Anchor[];
    }>
  >;
  readonly version: number;
  isCut: boolean;
  isPasted: boolean;
}

/** Takes comments along with their text. `threadsAt` finds those on a range, in the editor or in a view of it. */
export function createMoves(
  threadsAt: (
    range: Span,
    from: Editor
  ) => ReadonlyArray<Readonly<{ id: string; pieces: readonly Span[] }>>
) {
  let claim: Claim | null = null;
  return {
    /** Remembers the comments on text that somebody takes to the clipboard, and returns the number for it. None for a copy. */
    claim(from: Editor, isCopy: boolean): string | null {
      claim = null;
      const { state } = from;
      const range = rangeOf(selectionOf(state));
      if (isCopy || !range) return null;
      const { from: first, root, to: last } = ends(range);
      const textOf = (start: number, end: number) =>
        textInSpans(state, [span(start, end, root)]);
      const threads = threadsAt(range, from).map(({ id, pieces }) => {
        const inside: Spot[] = [];
        const outside: Spot[] = [];
        for (const piece of pieces) {
          const own = ends(piece);
          const start = Math.max(own.from, first);
          const end = Math.min(own.to, last);
          if (own.root !== root || start >= end) {
            outside.push([own.from, own.to]);
          } else {
            inside.push([
              textOf(first, start).length,
              textOf(first, end).length,
            ]);
            outside.push([own.from, start], [end, own.to]);
          }
        }
        return {
          id,
          inside,
          outside: outside.flatMap(([start, end]) =>
            start < end ? state.doc.anchor(span(start, end, root)) : []
          ),
        };
      });
      const moved = threads.filter(({ inside }) => inside.length);
      if (!moved.length) return null;
      const nonce = nanoid();
      claim = {
        expires: Date.now() + MAX_AGE,
        isCut: false,
        isPasted: false,
        nonce,
        source: state.doc.anchor(range),
        text: textOf(first, last),
        threads: moved,
        version: state.version,
      };
      return nonce;
    },
    /** Hears that the content with a number is about to go into the document. */
    expect(nonce: string | undefined) {
      if (claim) claim.isPasted = claim.nonce === nonce;
    },
    /** The new place of each comment, once an edit has put the text there. It works once for each cut. */
    finish({
      after,
      before: was,
      change,
    }: Receipt): ReadonlyArray<Readonly<{ anchor: Anchor; id: string }>> {
      if (!claim || change.origin === 'remote') return [];
      const { expires, isPasted, source, text, threads, version } = claim;
      const isGone = !after.doc.locate(source).pieces.length;
      if (was.version === version && isGone) claim.isCut = true;
      claim.isPasted = false;
      const end = rangeOf(selectionOf(after))?.focus;
      if (!isPasted || !claim.isCut || !isGone || !end) return [];
      if (Date.now() > expires) return [];
      // All text before the caret, in the form that `textInSpans` gives it.
      const lines: Array<Readonly<{ at: number; end: number; pos: number }>> =
        [];
      let before = '';
      for (const block of blocksIn(after, span(0, end.pos, end.root))) {
        const size = Math.max(0, end.pos - block.start);
        const own = innerText(after, block).slice(0, size);
        if (!own) continue;
        if (before) before += '\n';
        const at = before.length;
        before += own;
        lines.push({ at, end: before.length, pos: block.start });
      }
      const start = before.length - text.length;
      /** The parts of the document that a part of the text has, one for each block. */
      const spansOf = ([from, to]: Spot) =>
        lines.flatMap(({ at, end: last, pos }) =>
          start + from < last && start + to > at
            ? span(
                pos + Math.max(0, start + from - at),
                pos + Math.min(last, start + to) - at,
                end.root
              )
            : []
        );
      const spans = spansOf([0, text.length]);
      const isNew = spans.every(
        (each) => !was.doc.locate(after.doc.anchor(each)).pieces.length
      );
      if (!before.endsWith(text) || !spans.length || !isNew) return [];
      claim = null;
      return threads.map(({ id, inside, outside }) => ({
        anchor: joinAnchors([
          ...outside,
          ...inside.flatMap(spansOf).map((each) => after.doc.anchor(each)),
        ]),
        id,
      }));
    },
  };
}
