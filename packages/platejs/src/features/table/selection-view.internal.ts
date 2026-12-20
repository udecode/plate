import type { Editor, Selection } from '../../core';
import { countWork } from '../../core/ports';
import type { TableSelection } from './index';

const selections = new WeakMap<
  Editor,
  {
    children: readonly unknown[];
    selection: Selection;
    view: TableSelection;
  }
>();

export function readSelectionView(
  editor: Editor,
  resolve: (editor: Editor, selection: Selection) => TableSelection | null
) {
  const selection = editor.read.selection();
  if (!selection) return null;
  const children = editor.read.children(selection.root);
  const cached = selections.get(editor);
  if (cached?.selection === selection && cached.children === children) {
    countWork('table.selection.cacheHitCount');
    return cached.view;
  }
  const view = resolve(editor, selection);
  if (view) selections.set(editor, { children, selection, view });
  return view;
}
