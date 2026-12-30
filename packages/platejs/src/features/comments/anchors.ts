import {
  allBlocks,
  type Block,
  byId,
  captureTextQuoteAnchor,
  type Editor,
  ends,
  innerText,
  relocateTextQuoteAnchor,
  span,
  type Span,
} from '../../core';
import type { CommentAnchor } from './types';

export const normalizeCommentRoot = (
  root: string | undefined
): string | undefined =>
  root === undefined || root === '' || root === 'main' ? undefined : root;

const blockElementId = (block: Block, index: number): string =>
  typeof block.node.id === 'string' && block.node.id.length > 0
    ? block.node.id
    : `block:${index}`;

const findBlockAt = (
  blocks: readonly Block[],
  pos: number
): Readonly<{ block: Block; index: number }> | null => {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (pos >= block.at && pos <= block.end) {
      return { block, index: i };
    }
  }
  return blocks.length > 0 ? { block: blocks[0], index: 0 } : null;
};

const findBlockByElementId = (
  editor: Editor,
  blocks: readonly Block[],
  elementId: string,
  root?: string
): Block | null => {
  const key = byId(editor.state, elementId, root);
  if (key) {
    const hit = blocks.find((b) => b.key === key);
    if (hit) return hit;
  }
  for (let i = 0; i < blocks.length; i += 1) {
    if (blockElementId(blocks[i], i) === elementId) return blocks[i];
  }
  return null;
};

export const textInSpan = (editor: Editor, range: Span): string => {
  const { from, to, root } = ends(range);
  if (from === to) return '';
  const blocks = allBlocks(editor.state, root);
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.end <= from || block.start >= to) continue;
    const text = innerText(editor.state, block);
    const localStart = Math.max(0, from - block.start);
    const localEnd = Math.min(text.length, to - block.start);
    if (localEnd > localStart) {
      parts.push(text.slice(localStart, localEnd));
    }
  }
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
  const blocks = allBlocks(editor.state, root);
  if (blocks.length === 0) return null;
  const startHit = findBlockAt(blocks, from);
  const endHit = findBlockAt(blocks, to);
  if (!startHit || !endHit) return null;

  const captured = captureTextQuoteAnchor(editor.state, span(from, to, root));
  const exact = captured?.exact ?? textInSpan(editor, span(from, to, root));
  const startOffset = Math.max(0, from - startHit.block.start);
  const endOffset = Math.max(0, to - endHit.block.start);

  return {
    start: {
      elementId: blockElementId(startHit.block, startHit.index),
      offset: startOffset,
    },
    end: {
      elementId: blockElementId(endHit.block, endHit.index),
      offset: endOffset,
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
  const blocks = allBlocks(editor.state, root);
  if (blocks.length === 0) return null;

  const startBlock = findBlockByElementId(
    editor,
    blocks,
    anchor.start.elementId,
    root
  );
  const endBlock = findBlockByElementId(
    editor,
    blocks,
    anchor.end.elementId,
    root
  );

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
  const blocks = allBlocks(editor.state, root);
  const hit = findBlockAt(blocks, from);
  if (!hit) return null;
  return typeof hit.block.node.id === 'string' && hit.block.node.id.length > 0
    ? hit.block.node.id
    : null;
};
