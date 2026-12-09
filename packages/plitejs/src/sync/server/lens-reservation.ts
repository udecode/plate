import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getLensRuntimeHost } from '../../core/lens-host';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import {
  mapCanonicalRangeToView,
  mapViewRangeToCanonical,
} from '../../core/lens-text-mask';
import type { AnyEditor as Editor } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { EditorLens } from '../../interfaces/lens';
import type { Descendant } from '../../interfaces/node';

const textStreamLength = (children: readonly Descendant[]): number => {
  let len = 0;

  for (const child of children) {
    len += ElementApi.isElement(child) ? 1 : child.text.length;
  }

  return len;
};

const findElementInChildren = (
  children: readonly Descendant[],
  id: string
): Element | null => {
  for (const child of children) {
    if (!ElementApi.isElement(child)) continue;
    if ((child as { id?: unknown }).id === id) return child;
    const nested = findElementInChildren(child.children, id);

    if (nested) return nested;
  }

  return null;
};

const findProjectedElementWithRoot = (
  snap: LensProjectionSnapshot,
  id: string
): Readonly<{
  canonicalIndex: number;
  element: Element;
  root: string;
}> | null => {
  for (const [root, mapping] of snap.rootMappings) {
    for (
      let viewIdx = 0;
      viewIdx < mapping.projectedChildren.length;
      viewIdx += 1
    ) {
      const top = mapping.projectedChildren[viewIdx];

      if (!top || !ElementApi.isElement(top)) continue;
      const hit =
        (top as { id?: unknown }).id === id
          ? top
          : findElementInChildren(top.children, id);

      if (!hit) continue;
      const canonicalIndex = mapping.viewToCanonical[viewIdx];

      if (canonicalIndex === undefined) return null;

      return { canonicalIndex, element: hit, root };
    }
  }

  return null;
};

/**
 * Verifies that `blockId` is both visible and writable under every stage of
 * `lens` (including per-block `blocks.writable` predicates).
 */
export const verifyLensWritableBlock = (
  editor: Editor,
  lens: EditorLens,
  snap: LensProjectionSnapshot,
  blockId: string
): Readonly<{ element: Element; root: string }> | null => {
  const located = findProjectedElementWithRoot(snap, blockId);

  if (!located) return null;

  const owner = getEditorRuntimeOwner(editor);
  const session = getLensRuntimeHost().lensSessionOf(owner, lens);

  try {
    session.assertBlocksWritable([located.canonicalIndex], located.root, snap);
  } catch {
    return null;
  }

  return { element: located.element, root: located.root };
};

/**
 * Maps a lens-space soft reservation range onto canonical coordinates,
 * rejecting out-of-bounds offsets and ranges that overlap or bracket a
 * masked text span.
 */
export const mapLensReservationRangeToCanonical = (
  snap: LensProjectionSnapshot,
  root: string,
  range: Readonly<{ blockId: string; end: number; start: number }>
): Readonly<{ blockId: string; end: number; start: number }> | null => {
  const mapping = snap.rootMappings.get(root);

  if (!mapping) return null;

  const projectedEl = findElementInChildren(
    mapping.projectedChildren,
    range.blockId
  );

  if (!projectedEl) return null;

  const maxLen = textStreamLength(projectedEl.children);

  if (range.start < 0 || range.end < range.start || range.end > maxLen) {
    return null;
  }

  const stack = snap.elementTextMasks.get(range.blockId);

  if (!stack || stack.length === 0) {
    return range;
  }

  try {
    const mapped = mapViewRangeToCanonical(
      stack,
      range.start,
      range.end - range.start
    );

    return Object.freeze({
      blockId: range.blockId,
      end: mapped.cOffset + mapped.cLength,
      start: mapped.cOffset,
    });
  } catch {
    return null;
  }
};

/**
 * Projects a canonical conflict range back into lens coordinates so no
 * canonical masked offsets are disclosed to a `#13` lens caller.
 */
export const mapCanonicalReservationRangeToLens = (
  snap: LensProjectionSnapshot,
  range: Readonly<{ blockId: string; end: number; start: number }>
): Readonly<{
  maskedOnly: boolean;
  ranges: ReadonlyArray<
    Readonly<{ blockId: string; end: number; start: number }>
  >;
}> => {
  const stack = snap.elementTextMasks.get(range.blockId);

  if (!stack || stack.length === 0) {
    return { maskedOnly: false, ranges: [range] };
  }

  const projected = mapCanonicalRangeToView(stack, range.start, range.end);

  if (projected.length === 0) {
    return { maskedOnly: true, ranges: [] };
  }

  return {
    maskedOnly: false,
    ranges: projected.map(([start, end]) =>
      Object.freeze({ blockId: range.blockId, end, start })
    ),
  };
};
