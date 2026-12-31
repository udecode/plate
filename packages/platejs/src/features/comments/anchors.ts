import {
  type Block,
  captureTextQuoteAnchor,
  type Editor,
  type EditorState,
  ends,
  firstBlock,
  innerText,
  point,
  relocateTextQuoteAnchor,
  span,
  type Span,
  visitBlocks,
} from '../../core';
import { anchorIdOf, blockOfAnchorId, idOf } from '../../core/anchors';
import { textblockAt } from '../../core/read';
import type { CommentAnchor } from './types';

export const normalizeCommentRoot = (
  root: string | undefined
): string | undefined =>
  root === undefined || root === '' || root === 'main' ? undefined : root;

/** The block of text around a position, or the one that starts there. Any other position gets the first block. */
const findBlockAt = (
  state: EditorState,
  pos: number,
  root?: string
): Block | null => {
  const size = state.doc.size(root);
  const around = pos <= size ? textblockAt(state, point(pos, root)) : null;
  if (around) return around;
  const next = pos < size ? textblockAt(state, point(pos + 1, root)) : null;
  return next?.at === pos ? next : firstBlock(state, root);
};

export const textInSpan = (editor: Editor, range: Span): string => {
  const { from, to, root } = ends(range);
  if (from === to) return '';
  const parts: string[] = [];
  visitBlocks(editor, span(from, to, root), (block) => {
    if (block.end <= from || block.start >= to) return;
    const text = innerText(editor.state, block);
    const localStart = Math.max(0, from - block.start);
    const localEnd = Math.min(text.length, to - block.start);
    if (localEnd > localStart) {
      parts.push(text.slice(localStart, localEnd));
    }
  });
  return parts.join('\n');
};

/** Encodes a live document `Span` into a persistent quote-backed `CommentAnchor`. */
export function encodeCommentAnchor(
  editor: Editor,
  range: Span,
  options?: Readonly<{ revision?: string; root?: string }>
): CommentAnchor | null {
  const { from, to, root: spanRoot } = ends(range);
  if (from >= to) return null;
  const root = normalizeCommentRoot(options?.root ?? spanRoot);
  const { state } = editor;
  const start = findBlockAt(state, from, root);
  const end = findBlockAt(state, to, root);
  if (!start || !end) return null;

  const captured = captureTextQuoteAnchor(editor.state, span(from, to, root));
  const exact = captured?.exact ?? textInSpan(editor, span(from, to, root));

  return {
    start: {
      elementId: anchorIdOf(state, start),
      offset: Math.max(0, from - start.start),
    },
    end: {
      elementId: anchorIdOf(state, end),
      offset: Math.max(0, to - end.start),
    },
    quote: {
      exact,
      ...(captured?.prefix ? { prefix: captured.prefix } : {}),
      ...(captured?.suffix ? { suffix: captured.suffix } : {}),
    },
    ...(options?.revision ? { revision: options.revision } : {}),
    ...(root ? { root } : {}),
  };
}

export function resolveCommentAnchorSpan(
  editor: Editor,
  anchor: CommentAnchor
): Span | null {
  const root = normalizeCommentRoot(anchor.root);
  if (!firstBlock(editor, root)) return null;

  const { state } = editor;
  const startBlock = blockOfAnchorId(state, anchor.start.elementId, root);
  const endBlock = blockOfAnchorId(state, anchor.end.elementId, root);

  if (startBlock && endBlock) {
    const startText = innerText(editor.state, startBlock);
    const endText = innerText(editor.state, endBlock);
    const startOffset = Math.min(anchor.start.offset, startText.length);
    const endOffset = Math.min(anchor.end.offset, endText.length);
    const from = startBlock.start + startOffset;
    const to = endBlock.start + endOffset;
    if (to > from) {
      const candidate = span(from, to, root);
      const beforeInBlock = startText.slice(0, startOffset);
      const expectedPrefix = anchor.quote.prefix ?? '';
      const prefixCheckLen = Math.min(
        expectedPrefix.length,
        beforeInBlock.length
      );
      const prefixOk =
        prefixCheckLen === 0 ||
        beforeInBlock.endsWith(
          expectedPrefix.slice(expectedPrefix.length - prefixCheckLen)
        );
      const afterInBlock = endText.slice(endOffset);
      const expectedSuffix = anchor.quote.suffix ?? '';
      const suffixCheckLen = Math.min(
        expectedSuffix.length,
        afterInBlock.length
      );
      const suffixOk =
        suffixCheckLen === 0 ||
        afterInBlock.startsWith(expectedSuffix.slice(0, suffixCheckLen));
      if (
        !anchor.quote.exact ||
        (textInSpan(editor, candidate) === anchor.quote.exact &&
          prefixOk &&
          suffixOk)
      ) {
        return candidate;
      }
    }
  }

  if (!anchor.quote.exact) return null;
  const relocated = relocateTextQuoteAnchor(editor.state, {
    exact: anchor.quote.exact,
    prefix: anchor.quote.prefix ?? '',
    suffix: anchor.quote.suffix ?? '',
    ...(root ? { root } : {}),
  });
  return relocated.status === 'exact' || relocated.status === 'fuzzy'
    ? relocated.range
    : null;
}

export const elementIdAtSpan = (editor: Editor, range: Span): string | null => {
  const { from, root } = ends(range);
  const block = findBlockAt(editor.state, from, root);
  return block && idOf(block);
};
