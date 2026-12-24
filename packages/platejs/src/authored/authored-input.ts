import {
  AuthoredPolicyPort,
  childrenGet,
  type Editor,
  type Selection,
  type Transaction,
  rangeEquals,
  rangeIsExpanded,
  textDelete,
  textDeleteBackward,
  textDeleteForward,
  textInsert,
} from '../core';
import { getEditorViewAuthored } from '../core/view-authored-state';
import type { AuthoredApi } from './contracts';
import { isStruckNode, isVoidElementLike } from './node-helpers';

function inputMode(editor: Editor) {
  const view = getEditorViewAuthored(editor);
  if (view) return view.intent ?? 'preview';
  const port = editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  if (port && port.getViewMode() !== 'raw') return 'preview';
  return port?.getMode() === 'suggesting' ? 'propose' : 'edit';
}

export function isSuggestingModeActive(editor: Editor): boolean {
  return inputMode(editor) === 'propose';
}

export function applyAuthoredEdit(
  editor: Editor,
  tx: Transaction,
  sel: Selection | null,
  text: string,
  origin: string,
  root?: string
): boolean {
  const mode = inputMode(editor);
  if (mode === 'preview') return true;
  if (mode !== 'propose') {
    if (
      text &&
      !text.includes('\n') &&
      childrenGet(editor, root).every(
        (b) => isVoidElementLike(editor, b) || isStruckNode(b)
      )
    ) {
      textInsert(tx, text, { root });
      return true;
    }
    return false;
  }
  if (sel && sel.kind !== 'text' && sel.kind !== 'node') return false;
  if (text) {
    if (text.includes('\n')) return false;
    if (sel?.kind === 'text' && !rangeEquals(sel, tx.selection())) {
      tx.setSelection(sel);
    }
    // The authored transaction places replacements after struck text and
    // creates a paragraph when the root has no live text block.
    textInsert(tx, text, { root });
    return true;
  }
  if (sel?.kind === 'text' && rangeIsExpanded(sel)) {
    textDelete(tx, { at: sel, reverse: !origin.endsWith('Forward'), root });
    return true;
  }
  if (!sel || !origin.startsWith('input:delete')) return false;
  if (origin.endsWith('Forward')) textDeleteForward(tx, { root });
  else textDeleteBackward(tx, { root });
  return true;
}
