import { landTextWriteOutsideStruck } from '../core/content-landing';
import { withEditorUpdateRootScope } from '../core/draft-selection';
import {
  getSelection as editorGetSelection,
  isInline as editorIsInline,
  void as editorVoid,
} from '../core/editor-static-api';
import { getEditorUpdateRoot } from '../core/owner-store';
import { getChildList } from '../core/state-live-queries';
import { runEditorTransaction } from '../core/transaction-runner';
import type { EditorStaticApi } from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import { type Range, RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { refusesReadOnlyWrite } from './element-read-only';
import { insertDefaultChild } from './insert-default-child';

type BreakEditor = Parameters<EditorStaticApi['insertBreak']>[0];

export const prepareBreakTarget = (
  editor: BreakEditor,
  selection: Range | null | undefined,
  extraRefuse?: (landed: Range) => boolean
): Readonly<{ landed: Range | null; refused: boolean; root: string }> => {
  const root =
    (selection ? (selection.anchor.root ?? selection.focus.root) : undefined) ??
    getEditorUpdateRoot(editor);

  if (!selection) {
    return { landed: null, refused: false, root };
  }

  return withEditorUpdateRootScope(editor, root, () => {
    const landed = landTextWriteOutsideStruck(
      editor,
      selection,
      getChildList(editor)
    );

    if (refusesReadOnlyWrite(editor, landed) || extraRefuse?.(landed)) {
      return { landed, refused: true, root };
    }

    if (landed !== selection) {
      runEditorTransaction(editor, (tx) => {
        tx.setSelection(SelectionApi.text(landed));
      });
    }

    return { landed, refused: false, root };
  });
};

export const breakAtSelectedBlockVoid = (editor: BreakEditor) => {
  const selection = editorGetSelection(editor);

  if (
    !selection ||
    !RangeApi.isRange(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    return false;
  }

  const root = selection.anchor.root ?? getEditorUpdateRoot(editor);

  return withEditorUpdateRootScope(editor, root, () => {
    const voidEntry = editorVoid(editor, {
      at: selection.anchor,
      mode: 'highest',
    });

    if (!voidEntry) {
      return false;
    }

    const [voidNode, voidPath] = voidEntry;

    if (editorIsInline(editor, voidNode)) {
      return false;
    }

    insertDefaultChild(editor, PathApi.next(voidPath), { voids: true });

    return true;
  });
};
