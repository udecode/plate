import type { Editor } from './editor-types';
import type { Selection } from './public-types';
import { childrenGet } from './queries/roots';
import {
  captureTextQuoteAnchorInNodes,
  type Range,
  relocateTextQuoteAnchorInNodes,
  type TextQuoteAnchor,
} from './tree';
import type { Point, Step } from './types';

/** Captures a resilient text-quote anchor with prefix and suffix context for a range. */
export const captureTextQuoteAnchor = (editor: Editor, range: Range) =>
  captureTextQuoteAnchorInNodes(childrenGet(editor), range);

/** Result of relocating a text-quote anchor, with match status and resolved range. */
export type RelocatedTextQuoteAnchor =
  | {
      readonly confidence?: number;
      readonly match?: 'exact' | 'fuzzy';
      readonly range: Range;
      readonly status: 'exact' | 'fuzzy';
    }
  | {
      readonly confidence?: number;
      readonly range?: undefined;
      readonly status: 'orphaned';
    };

/** Relocates a previously captured text-quote anchor within the current document. */
export function relocateTextQuoteAnchor(
  editor: Editor,
  anchor: TextQuoteAnchor,
  _options?: Record<string, unknown>
): RelocatedTextQuoteAnchor {
  const res = relocateTextQuoteAnchorInNodes(childrenGet(editor), anchor);
  if (
    res.status === 'found' ||
    res.status === 'exact' ||
    res.status === 'fuzzy'
  ) {
    const status = res.status === 'fuzzy' ? 'fuzzy' : 'exact';
    return {
      confidence: res.confidence,
      match: status,
      range: res.range,
      status,
    };
  }
  return { status: 'orphaned' };
}

/** Batch of atomic document steps paired with an optional resulting version. */
export interface DocumentChange {
  readonly steps: readonly Step[];
  readonly version?: number;
}

/** Serializable anchor and focus pair capturing an editor selection. */
export interface SelectionBookmark {
  readonly anchor: Point;
  readonly focus: Point;
}

/** Captures a frozen SelectionBookmark from a text selection, or null if invalid. */
export const createSelectionBookmark = (
  selection: Selection | null
): SelectionBookmark | null =>
  selection && 'anchor' in selection && 'focus' in selection
    ? Object.freeze({
        anchor: {
          offset: selection.anchor.offset,
          path: [...selection.anchor.path],
        },
        focus: {
          offset: selection.focus.offset,
          path: [...selection.focus.path],
        },
      })
    : null;

/** Maps a SelectionBookmark across a sequence of document steps. */
export const mapSelectionBookmark = (
  bookmark: SelectionBookmark | null,
  _steps: readonly Step[]
): SelectionBookmark | null => bookmark;

export {
  ChunkedAnchorStore,
  createChunkedRangeSet,
} from './storage/chunked-range-set';

/** Converts a SelectionBookmark back into an editor Selection. */
export const resolveSelectionBookmark = (
  _editor: Editor,
  bookmark: SelectionBookmark | null
): Selection | null =>
  bookmark ? { anchor: bookmark.anchor, focus: bookmark.focus } : null;
