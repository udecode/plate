import type { DocumentJSON, Editor } from 'platejs';
import {
  readAISelectionExcerpt as readPlateAISelectionExcerpt,
  resolveAIVisibleView as resolvePlateAIVisibleView,
  serializeAIVisibleMarkdown as serializePlateAIVisibleMarkdown,
} from 'platejs/ai';

import { type AIVisibilityLens, aiVisibilityLens } from './ai-models';

export { type AIVisibilityLens, aiVisibilityLens };

/**
 * Resolve the lens-confined view for `aiVisibilityLens`, or `null` when the
 * active root is hidden by the lens.
 */
export const resolveAIVisibleView = (editor: Editor): DocumentJSON | null =>
  resolvePlateAIVisibleView(editor, aiVisibilityLens);

/**
 * Serializes the visible part of each block to Markdown, reading pending
 * suggestions as proposed when the editor reviews changes.
 */
export const serializeAIVisibleMarkdown = (
  editor: Editor,
  blockIds: Iterable<string>
): string =>
  serializePlateAIVisibleMarkdown(editor, blockIds, aiVisibilityLens);

/**
 * What the selection covers, for a question about it: the selected text when
 * it sits inside one block, otherwise the visible Markdown of each block the
 * selection touches, or of the block at the cursor.
 */
export const readAISelectionExcerpt = (
  editor: Editor
): Readonly<{ blockIds: readonly string[]; markdown: string }> =>
  readPlateAISelectionExcerpt(editor, aiVisibilityLens);
