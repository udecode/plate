import { createScopedAnchor } from '../core/anchor';
import { dispatchCommand } from '../core/command-dispatch';
import { getSetSite, withEditorUpdateRootScope } from '../core/draft-selection';
import { editorCommands } from '../core/editor-commands';
import { getRuntimeActiveTransaction as getActiveEditorTransaction } from '../core/editor-runtime';
import { void as editorVoid } from '../core/editor-static-api';
import { getEditorUpdateRoot } from '../core/owner-store';
import { refuseCrossing } from '../core/set-root';
import { getEditorStateView } from '../core/state-view';
import { runEditorTransaction } from '../core/transaction-runner';
import { preservesSelectionForExplicitTarget } from '../core/update-root-selection';
import {
  canApplyRawWholeBlockLanding,
  readWholeBlockLanding,
  writeWholeBlockLanding,
} from '../core/whole-block-landing';
import type {
  AnyEditor,
  EditorSliceDeletionOptions,
  EditorStaticApi,
} from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { getLocationRoot } from '../internal/root-location';
import { removeNodes } from '../transforms-node/remove-nodes';
import { deleteText } from '../transforms-text/delete-text';
import {
  deleteNodeSelection,
  refusesGridStructureNodeSelection,
} from './delete-backward';
import {
  refusesReadOnlyGridSelection,
  refusesReadOnlyNodeSelection,
  refusesReadOnlyWrite,
  resolveDraftGridSelectionRanges,
} from './element-read-only';

export type InternalSliceDeletionOptions = Omit<
  EditorSliceDeletionOptions,
  'at'
> & {
  at?: Location | NodeSelection;
};

export const applyDeleteSlice = (
  editor: AnyEditor,
  { at, direction = 'forward' }: InternalSliceDeletionOptions = {}
) => {
  runEditorTransaction(editor, (tx) => {
    const selection = tx.resolveTarget({ at });

    if (SelectionApi.isNode(selection)) {
      if (
        refusesReadOnlyNodeSelection(editor, selection) ||
        refusesGridStructureNodeSelection(editor, selection)
      ) {
        return;
      }

      const targetRoot = selection.root ?? getEditorUpdateRoot(editor);
      const preservesSelection = preservesSelectionForExplicitTarget(
        editor,
        at !== undefined,
        { targetRoot }
      );

      if (!preservesSelection) {
        tx.setSelection(selection);
      }
      deleteNodeSelection(
        editor,
        tx,
        selection,
        direction,
        !preservesSelection
      );
      return;
    }

    if (SelectionApi.isGrid(selection)) {
      const targetRoot = selection.root ?? getEditorUpdateRoot(editor);
      const ranges = resolveDraftGridSelectionRanges(
        editor,
        selection,
        targetRoot
      );

      for (const cellRange of ranges) {
        refuseCrossing(getSetSite(editor), cellRange, targetRoot);
      }

      if (refusesReadOnlyGridSelection(editor, selection)) {
        return;
      }

      for (let i = ranges.length - 1; i >= 0; i -= 1) {
        const cellRange = ranges[i];

        if (cellRange && RangeApi.isExpanded(cellRange)) {
          deleteText(editor, {
            at: cellRange,
            reverse: direction === 'backward',
          });
        }
      }
      return;
    }

    if (SelectionApi.isMultiRange(selection)) {
      let hasDeletable = false;

      for (const range of selection.ranges) {
        const targetRoot =
          getLocationRoot(range) ?? getEditorUpdateRoot(editor);

        if (RangeApi.isExpanded(range)) {
          refuseCrossing(getSetSite(editor), range, targetRoot);
          if (refusesReadOnlyWrite(editor, range)) {
            return;
          }
          hasDeletable = true;
        } else {
          const voidEntry = editorVoid(editor, { at: range.anchor });

          if (voidEntry) {
            const voidNodeSelection = SelectionApi.nodes([voidEntry[1]], {
              mode: 'object',
              ...(range.anchor.root !== undefined
                ? { root: range.anchor.root }
                : {}),
            });

            if (refusesReadOnlyNodeSelection(editor, voidNodeSelection)) {
              return;
            }
            hasDeletable = true;
          }
        }
      }

      if (!hasDeletable) return;

      const { primaryIndex, ranges } = selection;
      const rangeAnchors = ranges.map((range) => ({
        anchor: createScopedAnchor(editor, range.anchor, {
          association: 'forward',
          deletion: 'nearest',
        }),
        expanded: RangeApi.isExpanded(range),
        focus: createScopedAnchor(editor, range.focus, {
          association: 'forward',
          deletion: 'nearest',
        }),
        root: range.anchor.root,
        voidCaret:
          RangeApi.isCollapsed(range) &&
          Boolean(editorVoid(editor, { at: range.anchor })),
      }));
      const landedAnchors: Array<ReturnType<
        typeof createScopedAnchor<Point>
      > | null> = Array.from({ length: ranges.length }, () => null);

      try {
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          const entry = rangeAnchors[i];

          if (!entry) continue;

          const liveAnchor = entry.anchor.release();
          const liveFocus = entry.focus.release();

          if (!liveAnchor || !liveFocus) continue;

          const { root } = entry;
          const liveRange: Range = {
            anchor:
              root !== undefined && liveAnchor.root === undefined
                ? { ...liveAnchor, root }
                : liveAnchor,
            focus:
              root !== undefined && liveFocus.root === undefined
                ? { ...liveFocus, root }
                : liveFocus,
          };

          if (!entry.expanded || !RangeApi.isExpanded(liveRange)) {
            if (entry.voidCaret) {
              const liveVoid = editorVoid(editor, { at: liveRange.anchor });

              if (liveVoid) {
                landedAnchors[i] = createScopedAnchor(
                  editor,
                  liveRange.anchor,
                  {
                    association: 'backward',
                    deletion: 'nearest',
                  }
                );
                if (root !== undefined) {
                  withEditorUpdateRootScope(editor, root, () => {
                    removeNodes(editor, { at: liveVoid[1], voids: true });
                  });
                } else {
                  removeNodes(editor, { at: liveVoid[1], voids: true });
                }
                continue;
              }
            }

            landedAnchors[i] = createScopedAnchor(editor, liveRange.anchor, {
              association: 'forward',
              deletion: 'nearest',
            });
            continue;
          }

          landedAnchors[i] = createScopedAnchor(
            editor,
            RangeApi.start(liveRange),
            {
              association: 'backward',
              deletion: 'nearest',
            }
          );

          deleteText(editor, {
            at: liveRange,
            reverse: direction === 'backward',
          });
        }

        const landedRanges: Range[] = [];
        let mappedPrimary = 0;

        for (let i = 0; i < landedAnchors.length; i += 1) {
          const point = landedAnchors[i]?.release() ?? null;

          if (!point) continue;

          const root = ranges[i]?.anchor.root;
          const rootedPoint =
            root !== undefined && point.root === undefined
              ? { ...point, root }
              : point;

          if (i === primaryIndex) mappedPrimary = landedRanges.length;
          landedRanges.push({ anchor: rootedPoint, focus: rootedPoint });
        }

        if (landedRanges.length > 0) {
          tx.setSelection(
            SelectionApi.multiRange(landedRanges as [Range, ...Range[]], {
              primaryIndex: Math.min(mappedPrimary, landedRanges.length - 1),
            })
          );
        }
      } finally {
        for (const entry of rangeAnchors) {
          entry.anchor.release();
          entry.focus.release();
        }
        for (const anchor of landedAnchors) {
          anchor?.release();
        }
      }
      return;
    }

    if (
      selection &&
      RangeApi.isRange(selection) &&
      RangeApi.isExpanded(selection)
    ) {
      const targetRoot =
        getLocationRoot(selection) ?? getEditorUpdateRoot(editor);
      const preservesSelection = preservesSelectionForExplicitTarget(
        editor,
        at !== undefined,
        { targetRoot }
      );

      withEditorUpdateRootScope(editor, targetRoot, () => {
        refuseCrossing(getSetSite(editor), selection, targetRoot);
        if (refusesReadOnlyWrite(editor, selection)) {
          return;
        }

        const activeTx = getActiveEditorTransaction(editor);
        const state = activeTx ? getEditorStateView(editor) : null;
        const landingTarget =
          at !== undefined && !SelectionApi.isNode(at) ? at : selection;
        const landing =
          activeTx && state
            ? readWholeBlockLanding(state, landingTarget, {
                root: targetRoot,
                skipWholeDefault: true,
                tripleClicked: null,
              })
            : null;

        if (
          activeTx &&
          state &&
          landing &&
          (landing.keeps !== 'default' || !landing.whole) &&
          canApplyRawWholeBlockLanding(
            editor,
            state,
            selection,
            landing.blocks,
            targetRoot
          )
        ) {
          writeWholeBlockLanding(activeTx, landing, {
            at: selection,
            direction,
            preservesSelection,
          });
          return;
        }

        if (!preservesSelection) {
          tx.setSelection(SelectionApi.text(selection));
        }
        deleteText(editor, {
          at: selection,
          reverse: direction === 'backward',
        });
      });
    }
  });
};

export const deleteSlice: EditorStaticApi['deleteSlice'] = (
  editor,
  { at, direction = 'forward' } = {}
) => {
  const command = at === undefined ? { direction } : { at, direction };

  dispatchCommand(editor, editorCommands.deleteSlice, command);
};
