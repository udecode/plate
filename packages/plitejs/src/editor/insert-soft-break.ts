import {
  getCurrentMarks,
  setCurrentMarks,
  setTypedMarks,
  withEditorUpdateRootScope,
} from '../core/draft-selection';
import { getRuntimeActiveTransaction as getActiveEditorTransaction } from '../core/editor-runtime';
import { getSelection as editorGetSelection } from '../core/editor-static-api';
import { getEditorStateView } from '../core/state-view';
import { runEditorTransaction } from '../core/transaction-runner';
import {
  canApplyRawWholeBlockLanding,
  readRangeLanding,
  writeWholeBlockLanding,
} from '../core/whole-block-landing';
import type { EditorStaticApi } from '../interfaces/editor';
import { RangeApi } from '../interfaces/range';
import { withoutTypedMarks } from '../transforms-text/insert-text';
import {
  breakAtSelectedBlockVoid,
  prepareBreakTarget,
} from './block-void-break';
import { applyInsertTextCommand } from './insert-text';

export const applyInsertSoftBreak: EditorStaticApi['insertSoftBreak'] = (
  editor
) => {
  const selection = editorGetSelection(editor);

  if (selection && !RangeApi.isRange(selection)) {
    return;
  }

  const { landed, refused, root } = prepareBreakTarget(editor, selection);

  if (refused) {
    return;
  }

  withEditorUpdateRootScope(editor, root, () => {
    if (landed && breakAtSelectedBlockVoid(editor)) {
      return;
    }

    if (landed && RangeApi.isExpanded(landed)) {
      runEditorTransaction(editor, () => {
        const activeTx = getActiveEditorTransaction(editor);
        const state = activeTx ? getEditorStateView(editor) : null;
        const over =
          activeTx && state ? readRangeLanding(state, landed, root) : null;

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
  });
};
