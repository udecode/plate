import { dispatchCommand } from '../core/command-registry';
import { editorCommands } from '../core/editor-commands';
import { getEditorSchema } from '../core/editor-runtime';
import {
  getSelectionRoot,
  runEditorTransaction,
  withTransactionSpecDraftRead,
} from '../core/public-state';
import type { EditorStaticApi } from '../interfaces/editor';
import { parent as editorParent } from '../interfaces/editor';
import { type Node, NodeApi } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { unsetNodes } from '../transforms-node/unset-nodes';
import { isWritableMarkLeaf } from './element-read-only';
import { node } from './node';

export const applyRemoveMark: EditorStaticApi['removeMark'] = (editor, key) => {
  runEditorTransaction(editor, (tx) => {
    const selection = tx.resolveTarget();

    if (!selection) return;

    const root =
      SelectionApi.isSelection(selection) || RangeApi.isRange(selection)
        ? getSelectionRoot(editor, selection)
        : 'main';
    const match = (innerNode: Node, path: Path) =>
      NodeApi.isText(innerNode) && isWritableMarkLeaf(editor, path, root);
    if (
      SelectionApi.isNode(selection) ||
      SelectionApi.isGrid(selection) ||
      SelectionApi.isMultiRange(selection)
    ) {
      const ranges = withTransactionSpecDraftRead(editor, () =>
        editor.read.selection.ranges()
      );

      for (let i = ranges.length - 1; i >= 0; i -= 1) {
        const range = ranges[i];

        if (
          SelectionApi.isMultiRange(selection) &&
          RangeApi.isCollapsed(range)
        ) {
          continue;
        }
        unsetNodes(editor, key, {
          at: range,
          match,
          split: true,
          voids: true,
        });
      }
      return;
    }
    if (!RangeApi.isRange(selection)) return;
    const expandedSelection = RangeApi.isExpanded(selection);
    let markAcceptingVoidSelected = false;
    let selectedPath: Path | undefined;
    if (!expandedSelection) {
      const [selectedNode, path] = node(editor, selection);
      selectedPath = path;
      if (selectedNode && match(selectedNode, path)) {
        const [parentNode] = editorParent(editor, path);
        markAcceptingVoidSelected =
          NodeApi.isElement(parentNode) &&
          getEditorSchema(editor).isMarkableVoid(parentNode);
      }
    }
    if (markAcceptingVoidSelected && selectedPath) {
      unsetNodes(editor, key, {
        at: selectedPath,
        match,
        voids: true,
      });
    } else if (expandedSelection) {
      unsetNodes(editor, key, {
        match,
        split: true,
        voids: true,
      });
    } else {
      const [, currentPath] = node(editor, selection);

      if (!isWritableMarkLeaf(editor, currentPath, root)) {
        return;
      }

      const marks = { ...tx.getSelectionMarks() };
      delete marks[key as keyof Node];
      tx.setMarks(marks);
    }
  });
};

export const removeMark: EditorStaticApi['removeMark'] = (editor, key) => {
  dispatchCommand(editor, editorCommands.removeMark, {
    key,
  });
};
