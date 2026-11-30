import { dispatchCommand } from '../core/command-registry';
import { landTextWriteOutsideStruck } from '../core/content-landing';
import { editorCommands } from '../core/editor-commands';
import {
  getActiveEditorTransaction,
  getChildList,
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
import { SelectionApi } from '../interfaces/selection';
import { withoutTypedMarks } from '../transforms-text/insert-text';
import { breakAtSelectedBlockVoid } from './block-void-break';
import { refusesReadOnlyWrite } from './element-read-only';
import { applyInsertTextCommand } from './insert-text';

export const applyInsertSoftBreak: EditorStaticApi['insertSoftBreak'] = (
  editor
) => {
  const selection = editorGetSelection(editor);

  if (selection && !RangeApi.isRange(selection)) {
    return;
  }

  const landed =
    selection &&
    landTextWriteOutsideStruck(editor, selection, getChildList(editor));

  if (landed && refusesReadOnlyWrite(editor, landed)) {
    return;
  }

  if (landed && landed !== selection) {
    runEditorTransaction(editor, (tx) => {
      tx.setSelection(SelectionApi.text(landed));
    });
  }

  if (landed && breakAtSelectedBlockVoid(editor)) {
    return;
  }

  if (landed && RangeApi.isExpanded(landed)) {
    runEditorTransaction(editor, () => {
      const activeTx = getActiveEditorTransaction(editor);
      const state = activeTx ? getEditorStateView(editor) : null;
      const targetRoot =
        landed.anchor.root ?? landed.focus.root ?? getEditorUpdateRoot(editor);
      const over =
        activeTx && state ? readRangeLanding(state, landed, targetRoot) : null;

      if (
        activeTx &&
        state &&
        over &&
        canApplyRawWholeBlockLanding(
          editor,
          state,
          landed,
          over.landing.blocks,
          over.root
        )
      ) {
        writeWholeBlockLanding(activeTx, over.landing, {
          at: landed,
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
