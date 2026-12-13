import type { AnyEditor, RootKey } from '../interfaces/editor';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import {
  type EditorSelection,
  type MultiRangeSelection,
  SelectionApi,
} from '../interfaces/selection';
import { type Anchor, createScopedAnchor } from './anchor';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
} from './draft-selection';
import { getEditorUpdateRoot } from './owner-store';

export const isSelectionInUpdateRoot = (
  editor: AnyEditor,
  targetRoot: RootKey = getEditorUpdateRoot(editor)
): boolean => {
  const selection = getCurrentSelection(editor);

  if (!selection) return false;

  const selectionRoot =
    SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);

  return selectionRoot === targetRoot;
};

export const isSelectionInOtherRoot = (
  editor: AnyEditor,
  targetRoot: RootKey = getEditorUpdateRoot(editor)
): boolean => {
  const selection = getCurrentSelection(editor);

  if (!selection) return false;

  const selectionRoot =
    SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);

  return selectionRoot !== targetRoot;
};

export const preservesSelectionForExplicitTarget = (
  editor: AnyEditor,
  hasExplicitAt: boolean,
  {
    preserveNull = false,
    targetRoot = getEditorUpdateRoot(editor),
  }: Readonly<{
    preserveNull?: boolean;
    targetRoot?: RootKey;
  }> = {}
): boolean => {
  if (!hasExplicitAt) return false;

  const selection = getCurrentSelection(editor);

  if (selection === null) return preserveNull;

  const selectionRoot =
    SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);

  return selectionRoot !== targetRoot;
};

const withPointRoot = (point: Point, root: RootKey): Point =>
  root !== 'main' && point.root === undefined ? { ...point, root } : point;

export const runMultiRangeEdits = (
  editor: AnyEditor,
  tx: {
    getModelSelection: () => EditorSelection | null;
    setSelection: (selection: EditorSelection | null) => void;
  },
  selection: MultiRangeSelection,
  applyRange: (range: Range, index: number) => 'applied' | 'skip'
) => {
  const targetRoot =
    SelectionApi.root(selection) ?? getEditorUpdateRoot(editor);
  const { primaryIndex } = selection;
  const rangeAnchors = selection.ranges.map((range) => ({
    anchor: createScopedAnchor(editor, range.anchor, {
      association: 'backward',
      deletion: 'nearest',
    }),
    focus: createScopedAnchor(editor, range.focus, {
      association: 'forward',
      deletion: 'nearest',
    }),
  }));
  const landedAnchors: Array<{
    anchor: Anchor<Point>;
    focus: Anchor<Point>;
  } | null> = Array.from({ length: rangeAnchors.length }, () => null);

  try {
    for (let i = rangeAnchors.length - 1; i >= 0; i -= 1) {
      const pair = rangeAnchors[i];

      if (!pair) continue;

      const anchorPoint = pair.anchor.release();
      const focusPoint = pair.focus.release();

      if (!anchorPoint || !focusPoint) continue;

      const currentRange: Range = {
        anchor: withPointRoot(anchorPoint, targetRoot),
        focus: withPointRoot(focusPoint, targetRoot),
      };

      tx.setSelection(SelectionApi.text(currentRange));

      const outcome = applyRange(currentRange, i);

      if (outcome === 'skip') {
        landedAnchors[i] = {
          anchor: createScopedAnchor(editor, currentRange.anchor, {
            association: 'backward',
            deletion: 'nearest',
          }),
          focus: createScopedAnchor(editor, currentRange.focus, {
            association: 'forward',
            deletion: 'nearest',
          }),
        };
        continue;
      }

      const live = tx.getModelSelection();
      const landedPoint =
        live && RangeApi.isRange(live)
          ? RangeApi.end(live)
          : RangeApi.start(currentRange);

      landedAnchors[i] = {
        anchor: createScopedAnchor(editor, landedPoint, {
          association: 'forward',
          deletion: 'nearest',
        }),
        focus: createScopedAnchor(editor, landedPoint, {
          association: 'forward',
          deletion: 'nearest',
        }),
      };
    }

    const finalRanges: Range[] = [];

    for (const pair of landedAnchors) {
      if (!pair) continue;

      const anchor = pair.anchor.release();
      const focus = pair.focus.release();

      if (!anchor || !focus) continue;

      finalRanges.push({
        anchor: withPointRoot(anchor, targetRoot),
        focus: withPointRoot(focus, targetRoot),
      });
    }

    const firstRange = finalRanges[0];

    if (finalRanges.length === 1 && firstRange) {
      tx.setSelection(SelectionApi.text(firstRange));
    } else if (finalRanges.length > 1) {
      tx.setSelection(
        SelectionApi.multiRange(finalRanges as [Range, ...Range[]], {
          primaryIndex: Math.min(primaryIndex, finalRanges.length - 1),
        })
      );
    }
  } finally {
    for (const pair of rangeAnchors) {
      pair.anchor.release();
      pair.focus.release();
    }
    for (const pair of landedAnchors) {
      pair?.anchor.release();
      pair?.focus.release();
    }
  }
};
