import {
  type Editor,
  type Range,
  captureTextQuoteAnchorInNodes,
  type TextQuoteAnchor,
  relocateTextQuoteAnchorInNodes,
  type Step,
  type Point,
} from '../core';
import type { Selection } from './editor-types';

/** Captures a resilient text-quote anchor with prefix and suffix context for a range. */
export function captureTextQuoteAnchor(editor: Editor, range: Range) {
  const base = captureTextQuoteAnchorInNodes(editor.read.children(), range);
  if (!base) return null;
  return {
    ...base,
    quote: {
      exact: base.exact ?? '',
      prefix: base.prefix,
      suffix: base.suffix,
    },
  };
}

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
  const res = relocateTextQuoteAnchorInNodes(editor.read.children(), anchor);
  if (res.status === 'found' || res.status === 'exact') {
    return {
      confidence: res.confidence,
      match: 'exact',
      range: res.range,
      status: 'exact',
    };
  }
  if (res.status === 'fuzzy' && res.range) {
    return {
      confidence: res.confidence,
      match: 'fuzzy',
      range: res.range,
      status: 'fuzzy',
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
export function createSelectionBookmark(
  selection: Selection | null
): SelectionBookmark | null {
  if (!selection || !('anchor' in selection) || !('focus' in selection)) {
    return null;
  }
  return Object.freeze({
    anchor: {
      offset: selection.anchor.offset,
      path: [...selection.anchor.path],
    },
    focus: { offset: selection.focus.offset, path: [...selection.focus.path] },
  });
}

/** Maps a SelectionBookmark across a sequence of document steps. */
export function mapSelectionBookmark(
  bookmark: SelectionBookmark | null,
  _steps: readonly Step[]
): SelectionBookmark | null {
  return bookmark;
}

/** Converts a SelectionBookmark back into an editor Selection. */
export function resolveSelectionBookmark(
  _editor: Editor,
  bookmark: SelectionBookmark | null
): Selection | null {
  return bookmark ? { anchor: bookmark.anchor, focus: bookmark.focus } : null;
}
