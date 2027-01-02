import {
  type Anchor,
  blocksIn,
  type Editor,
  type EditorState,
  ends,
  firstBlock,
  innerText,
  relocateTextQuoteAnchor,
  span,
  type Span,
} from '../../core';
import { blockOfAnchorId, idOf } from '../../core/anchors';
import { savePlace, textInSpans } from '../../core/places';
import type { CommentAnchor, CommentAnchorPart } from './types';

export const normalizeCommentRoot = (
  root: string | undefined
): string | undefined => (root === 'main' ? undefined : root || undefined);

/**
 * Saves the place of a range for a thread, or of some text that is in parts. `docAnchor` names the letters when that is not
 * all of it. Null for a range without text, unless `docAnchor` names such a place.
 */
export function encodeCommentAnchor(
  editor: Editor,
  range: Span | readonly Span[],
  {
    docAnchor,
    order,
    revision,
    root: own,
    suggested,
  }: Readonly<{
    docAnchor?: Anchor;
    order?: number | undefined;
    revision?: string;
    root?: string;
    suggested?: boolean;
  }> = {}
): CommentAnchor | null {
  const parts = [range].flat().flatMap((each) => {
    const { from, root, to } = ends(each);
    return from < to || docAnchor
      ? span(from, to, normalizeCommentRoot(own ?? root))
      : [];
  });
  const place = savePlace(editor, parts, docAnchor);
  return (
    place && {
      ...place,
      ...(order && { order }),
      ...(revision && { revision }),
      ...(suggested && { suggested }),
    }
  );
}

const withoutAtoms = (text: string) => text.replaceAll(/[\n\uFFFC]/g, '');
/** Finds the parts of a saved anchor in a document that has other names for its letters, each on its own. */
export function resolveCommentAnchorSpans(
  state: EditorState,
  anchor: CommentAnchor
): readonly Span[] {
  const { more = [], root: own, suggested } = anchor;
  const root = normalizeCommentRoot(own);
  return suggested || !firstBlock(state, root)
    ? []
    : [anchor, ...more].flatMap((part) => spanOf(state, part, root) ?? []);
}
function spanOf(
  state: EditorState,
  { end, quote, start }: CommentAnchorPart,
  root: string | undefined
): Span | null {
  const first = blockOfAnchorId(state, start.elementId, root);
  const last = blockOfAnchorId(state, end.elementId, root);
  const { exact, prefix = '', suffix = '' } = quote;
  if (first && last) {
    const head = innerText(state, first);
    const tail = innerText(state, last);
    const range = span(
      first.start + Math.min(start.offset, head.length),
      last.start + Math.min(end.offset, tail.length),
      root
    );
    const before = withoutAtoms(head.slice(0, start.offset));
    const after = withoutAtoms(tail.slice(end.offset));
    // The quote can have more text around it than the block has, or less.
    const isSame =
      withoutAtoms(textInSpans(state, [range])) === withoutAtoms(exact) &&
      (before.endsWith(prefix) || prefix.endsWith(before)) &&
      (after.startsWith(suffix) || suffix.startsWith(after));
    const isPoint =
      start.elementId === end.elementId && start.offset === end.offset;
    const isInOrder = isPoint || range.focus.pos > range.anchor.pos;
    if (isInOrder && (!exact || isSame)) return range;
  }
  if (!exact) return null;
  const found = relocateTextQuoteAnchor(state, {
    exact: exact.replaceAll('\n', ''),
    prefix,
    suffix,
    ...(root && { root }),
  });
  return found.status === 'exact' || found.status === 'fuzzy'
    ? found.range
    : null;
}

export const elementIdAtSpan = (editor: Editor, range: Span): string | null => {
  const { from, root } = ends(range);
  const [block] = blocksIn(editor, span(from, from, root));
  return block ? idOf(block) : null;
};
