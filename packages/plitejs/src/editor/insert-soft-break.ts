import { dispatchCommand } from '../core/command-registry';
import { editorCommands } from '../core/editor-commands';
import {
  getActiveEditorTransaction,
  getCurrentMarks,
  getEditorStateView,
  getEditorUpdateRoot,
  runEditorTransaction,
  setCurrentMarks,
  setTypedMarks,
} from '../core/public-state';
import {
  canApplyRawWholeBlockLanding,
  readRangeLanding,
  writeWholeBlockLanding,
} from '../core/whole-block-landing';
import {
  type EditorStaticApi,
  getSelection as editorGetSelection,
} from '../interfaces/editor';
import { RangeApi } from '../interfaces/range';
import { withoutTypedMarks } from '../transforms-text/insert-text';
import { breakAtSelectedBlockVoid } from './block-void-break';
import { refusesReadOnlyWrite } from './element-read-only';
import { applyInsertTextCommand } from './insert-text';

export const applyInsertSoftBreak: EditorStaticApi['insertSoftBreak'] = (
  editor
) => {
  const selection = editorGetSelection(editor);

  if (
    selection &&
    RangeApi.isRange(selection) &&
    refusesReadOnlyWrite(editor, selection)
  ) {
    return;
  }

  if (breakAtSelectedBlockVoid(editor)) {
    return;
  }

  if (
    selection &&
    RangeApi.isRange(selection) &&
    RangeApi.isExpanded(selection)
  ) {
    runEditorTransaction(editor, () => {
      const activeTx = getActiveEditorTransaction(editor);
      const state = activeTx ? getEditorStateView(editor) : null;
      const targetRoot =
        selection.anchor.root ??
        selection.focus.root ??
        getEditorUpdateRoot(editor);
      const over =
        activeTx && state
          ? readRangeLanding(state, selection, targetRoot)
          : null;

      if (
        activeTx &&
        state &&
        over &&
        canApplyRawWholeBlockLanding(
          editor,
          state,
          selection,
          over.landing.blocks,
          over.root
        )
      ) {
        writeWholeBlockLanding(activeTx, over.landing, {
          at: selection,
          direction: 'backward',
        });
      }
    });
  }

  const explicit = getCurrentMarks(editor);

  if (explicit) setCurrentMarks(editor, withoutTypedMarks(editor, explicit));
  setTypedMarks(editor, null);
  applyInsertTextCommand(editor, '\n');
};

export const insertSoftBreak: EditorStaticApi['insertSoftBreak'] = (editor) => {
  dispatchCommand(editor, editorCommands.insertSoftBreak);
};
