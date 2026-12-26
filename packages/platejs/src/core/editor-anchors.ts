import type { Editor } from './editor-types';
import type { Selection } from './public-types';
import { childrenGet, nodeGet } from './queries/roots';
import { mapSelection, normalizeMappedRoot } from './step-mapping';
import {
  captureTextQuoteAnchorInNodes,
  type Range,
  relocateTextQuoteAnchorInNodes,
  selectionRoot,
  type TextQuoteAnchor,
  type TextQuoteRelocateOptions,
} from './tree';
import { isTextNode, type Point, type Step } from './types';

/** Captures a resilient text-quote anchor with prefix and suffix context for a range. */
export const captureTextQuoteAnchor = (
  editor: Editor,
  range: Range,
  options?: { readonly contextLength?: number }
) => {
  const root = normalizeMappedRoot(selectionRoot(range) ?? editor.state.root);
  const nodes = childrenGet(editor, root);
  return captureTextQuoteAnchorInNodes(nodes, range, {
    ...options,
    ...(root ? { roots: { [root]: nodes } } : {}),
  });
};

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
  options?: TextQuoteRelocateOptions
): RelocatedTextQuoteAnchor {
  const r = normalizeMappedRoot(
    options?.root ?? anchor.root ?? editor.state.root
  );
  const res = relocateTextQuoteAnchorInNodes(childrenGet(editor, r), anchor, {
    ...options,
    ...(r ? { root: r } : {}),
  });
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
  readonly root?: string;
}

const freezeBookmark = (
  anchor: Point,
  focus: Point,
  root?: string
): SelectionBookmark =>
  Object.freeze({
    anchor: { offset: anchor.offset, path: [...anchor.path] },
    focus: { offset: focus.offset, path: [...focus.path] },
    ...(root ? { root } : {}),
  });

/** Captures a frozen SelectionBookmark from a text selection, or null if invalid. */
export const createSelectionBookmark = (
  selection: Selection | null
): SelectionBookmark | null =>
  selection && 'anchor' in selection && 'focus' in selection
    ? freezeBookmark(
        selection.anchor,
        selection.focus,
        normalizeMappedRoot(selectionRoot(selection))
      )
    : null;

/** Maps a SelectionBookmark across a sequence of document steps. */
export function mapSelectionBookmark(
  bookmark: SelectionBookmark | null,
  steps: readonly Step[]
): SelectionBookmark | null {
  if (!bookmark || !steps.length) return bookmark;
  const initRoot = normalizeMappedRoot(selectionRoot(bookmark));
  let sel: import('./types').Selection | null = {
    anchor: bookmark.anchor,
    focus: bookmark.focus,
    kind: 'text',
    ...(initRoot ? { root: initRoot } : {}),
  };
  const start = sel;
  for (const step of steps) {
    sel = mapSelection(sel, step, 1);
    if (!sel || sel.kind !== 'text') return null;
  }
  return sel === start
    ? bookmark
    : freezeBookmark(sel.anchor, sel.focus, normalizeMappedRoot(sel.root));
}

export {
  AnchorRegistry,
  createChunkedRangeSet,
} from './storage/chunked-range-set';

/** Converts a SelectionBookmark back into an editor Selection. */
export function resolveSelectionBookmark(
  editor: Editor,
  bookmark: SelectionBookmark | null
): Selection | null {
  if (!bookmark) return null;
  const root = normalizeMappedRoot(selectionRoot(bookmark));
  const aNode = nodeGet(editor, bookmark.anchor.path, root);
  const fNode = nodeGet(editor, bookmark.focus.path, root);
  if (!aNode || !fNode || !isTextNode(aNode) || !isTextNode(fNode)) return null;
  const clamp = (pt: Point, len: number): Point => ({
    offset: Math.max(0, Math.min(pt.offset, len)),
    path: [...pt.path],
    ...(root ? { root } : {}),
  });
  return {
    anchor: clamp(bookmark.anchor, aNode.text.length),
    focus: clamp(bookmark.focus, fNode.text.length),
    ...(root ? { root } : {}),
  };
}
