import type {
  AnyEditor,
  ContentSlice,
  EditorStateView,
  TextTarget,
  TransactionSpec,
} from '../interfaces/editor';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { createScopedAnchor } from './anchor';
import { getEditorRuntimeOwner } from './editor-runtime';
import { getViewLensSession } from './lens-host';
import { toInternalRoot } from './public-root';
import {
  buildMultiRangeLandedSelection,
  withSharedPasteToken,
} from './slice-fit';
import { capturePasteLoss, notePasteLoss } from './slice-landing';
import { applyTransactionSpec } from './transaction-spec';

type ReplaceSliceInput = Readonly<{
  options?: Readonly<{ at?: TextTarget }>;
  slice: ContentSlice;
}>;

type ReplaceSliceEvaluation = Readonly<{
  materialHandlers: readonly string[];
  nativeEquivalent: boolean;
  result: TransactionSpec | false;
}>;

export const fanoutMultiRangeReplaceSlice = ({
  editor,
  evaluate,
  input,
  state,
}: Readonly<{
  editor: AnyEditor;
  evaluate: (nextInput: ReplaceSliceInput) => ReplaceSliceEvaluation;
  input: ReplaceSliceInput;
  state: EditorStateView;
}>): ReplaceSliceEvaluation | undefined => {
  if (input.options?.at !== undefined) return undefined;

  const currentSelection = state.selection.value();

  if (!SelectionApi.isMultiRange(currentSelection)) return undefined;

  const owner = getEditorRuntimeOwner(editor);
  const lensSession = getViewLensSession(editor);
  const defaultRoot = toInternalRoot(state.view.root());
  const { primaryIndex, ranges } = currentSelection;
  const materialHandlers = new Set<string>();
  let allSucceeded = true;
  let anyLossy = false;

  const liftPoint = (point: Point): Point | null => {
    if (!lensSession) return point;

    try {
      return lensSession.liftViewPoint(
        point,
        defaultRoot,
        lensSession.projectCurrent('stored')
      );
    } catch {
      return null;
    }
  };

  const projectPoint = (point: Point): Point | null =>
    lensSession
      ? lensSession.mapCanonicalPointToView(
          point,
          defaultRoot,
          lensSession.projectCurrent('stored')
        )
      : point;

  const canonicalRanges: Array<{
    anchor: Point;
    focus: Point;
    root: Point['root'];
  }> = [];

  for (const range of ranges) {
    const canonicalAnchor = liftPoint(range.anchor);
    const canonicalFocus = liftPoint(range.focus);

    if (!canonicalAnchor || !canonicalFocus) {
      return Object.freeze({
        materialHandlers: Object.freeze([]),
        nativeEquivalent: false,
        result: false,
      });
    }
    canonicalRanges.push({
      anchor: canonicalAnchor,
      focus: canonicalFocus,
      root: range.anchor.root,
    });
  }

  const spec = withSharedPasteToken(editor, () =>
    state.transaction((tx) => {
      const pendingAnchors = canonicalRanges.map((range) => ({
        anchor: createScopedAnchor(owner, range.anchor, {
          association: 'forward',
          deletion: 'nearest',
        }),
        focus: createScopedAnchor(owner, range.focus, {
          association: 'forward',
          deletion: 'nearest',
        }),
        root: range.root,
      }));
      const anchors: Array<ReturnType<
        typeof createScopedAnchor<Point>
      > | null> = Array.from({ length: ranges.length }, () => null);

      try {
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          const pending = getDefined(pendingAnchors[i]);
          const liveCanonicalAnchor = pending.anchor.release();
          const liveCanonicalFocus = pending.focus.release();

          if (!liveCanonicalAnchor || !liveCanonicalFocus) {
            allSucceeded = false;
            return;
          }

          const rootedCanonicalAnchor =
            pending.root !== undefined && liveCanonicalAnchor.root === undefined
              ? { ...liveCanonicalAnchor, root: pending.root }
              : liveCanonicalAnchor;
          const rootedCanonicalFocus =
            pending.root !== undefined && liveCanonicalFocus.root === undefined
              ? { ...liveCanonicalFocus, root: pending.root }
              : liveCanonicalFocus;
          const viewAnchor = projectPoint(rootedCanonicalAnchor);
          const viewFocus = projectPoint(rootedCanonicalFocus);

          if (!viewAnchor || !viewFocus) {
            allSucceeded = false;
            return;
          }

          const targetRange: Range = {
            anchor:
              pending.root !== undefined && viewAnchor.root === undefined
                ? { ...viewAnchor, root: pending.root }
                : viewAnchor,
            focus:
              pending.root !== undefined && viewFocus.root === undefined
                ? { ...viewFocus, root: pending.root }
                : viewFocus,
          };
          const beforeSel = tx.selection.value();
          const fallbackAnchor = createScopedAnchor(
            owner,
            RangeApi.end({
              anchor: rootedCanonicalAnchor,
              focus: rootedCanonicalFocus,
            }),
            {
              association: 'forward',
              deletion: 'nearest',
            }
          );

          anchors[i] = fallbackAnchor;

          const { lossy, result: evaluation } = capturePasteLoss(editor, () =>
            evaluate({
              ...input,
              options: { ...input.options, at: targetRange },
            })
          );

          for (const handler of evaluation.materialHandlers) {
            materialHandlers.add(handler);
          }

          if (evaluation.result === false) {
            allSucceeded = false;
            return;
          }
          if (lossy) anyLossy = true;

          applyTransactionSpec(owner, evaluation.result);

          const afterSel = tx.selection.value();

          if (
            afterSel &&
            SelectionApi.isText(afterSel) &&
            afterSel !== beforeSel
          ) {
            const liftedFocus = liftPoint(afterSel.focus);

            if (liftedFocus) {
              fallbackAnchor.release();
              const rootedFocus =
                pending.root !== undefined && liftedFocus.root === undefined
                  ? { ...liftedFocus, root: pending.root }
                  : liftedFocus;

              anchors[i] = createScopedAnchor(owner, rootedFocus, {
                association: 'forward',
                deletion: 'nearest',
              });
            }
          }
        }

        const landedPoints = anchors.map((anchor) => {
          const point = anchor ? anchor.release() : null;

          return point ? projectPoint(point) : null;
        });
        const landedSelection = buildMultiRangeLandedSelection(
          landedPoints,
          primaryIndex
        );

        if (landedSelection) {
          tx.selection.set(landedSelection);
        }
      } finally {
        for (const pending of pendingAnchors) {
          pending.anchor.release();
          pending.focus.release();
        }
        for (const anchor of anchors) anchor?.release();
      }
    })
  );

  notePasteLoss(editor, allSucceeded && anyLossy);

  return Object.freeze({
    materialHandlers: Object.freeze([...materialHandlers]),
    nativeEquivalent: false,
    result: allSucceeded ? spec : false,
  });
};
