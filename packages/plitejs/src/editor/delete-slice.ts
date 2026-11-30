import { dispatchCommand } from '../core/command-registry';
import { editorCommands } from '../core/editor-commands';
import {
  getActiveEditorTransaction,
  getEditorStateView,
  getEditorUpdateRoot,
  getSetSite,
  runEditorTransaction,
} from '../core/public-state';
import { refuseCrossing } from '../core/set-root';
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
import { RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { getLocationRoot } from '../internal/root-location';
import { deleteText } from '../transforms-text/delete-text';
import {
  deleteNodeSelection,
  refusesGridStructureNodeSelection,
} from './delete-backward';
import {
  refusesReadOnlyNodeSelection,
  refusesReadOnlyWrite,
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
