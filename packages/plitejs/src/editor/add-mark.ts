import {
  getSelectionRoot,
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from '../core/draft-selection';
import { getEditorSchema } from '../core/editor-runtime';
import {
  hasReadOnlyAncestorOrOwner,
  hasReadOnlyOwnerRoot,
  schemaHasReadOnlyElement,
} from '../core/non-writable';
import { runEditorTransaction } from '../core/transaction-runner';
import type { EditorStaticApi } from '../interfaces/editor';
import { type Node, NodeApi } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { setNodes } from '../transforms-node/set-nodes';
import { isMarkableVoidLeaf, isWritableMarkLeaf } from './element-read-only';
import { node } from './node';

export const applyAddMark: EditorStaticApi['addMark'] = (
  editor,
  key,
  value
) => {
  runEditorTransaction(editor, (tx) => {
    const selection = tx.resolveTarget();

    if (!selection) return;
    const schema = getEditorSchema(editor);
    const root =
      SelectionApi.isSelection(selection) || RangeApi.isRange(selection)
        ? getSelectionRoot(editor, selection)
        : 'main';

    const match = (innerNode: Node, path: Path) =>
      NodeApi.isText(innerNode) && isWritableMarkLeaf(editor, path, root, key);
    const hasReadOnlyElements = schemaHasReadOnlyElement(editor);
    const setNodesMatch = hasReadOnlyElements
      ? (innerNode: Node, path: Path) =>
          NodeApi.isText(innerNode) &&
          !hasReadOnlyAncestorOrOwner(editor, path, root)
      : undefined;
    if (!hasReadOnlyElements && hasReadOnlyOwnerRoot(editor, root)) {
      return;
    }
    withEditorUpdateRootScope(editor, root, () => {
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
          setNodes(
            editor,
            { [key]: value },
            {
              at: range,
              marks: true,
              match: setNodesMatch,
              split: true,
              voids: true,
            }
          );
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
          markAcceptingVoidSelected = isMarkableVoidLeaf(editor, path, root);
        }
      }
      if (markAcceptingVoidSelected && selectedPath) {
        setNodes(
          editor,
          { [key]: value },
          {
            at: selectedPath,
            marks: true,
            match: setNodesMatch,
            voids: true,
          }
        );
      } else if (expandedSelection) {
        setNodes(
          editor,
          { [key]: value },
          {
            marks: true,
            match: setNodesMatch,
            split: true,
            voids: true,
          }
        );
      } else {
        const [, currentPath] = node(editor, selection);

        if (!isWritableMarkLeaf(editor, currentPath, root, key)) {
          return;
        }
        const currentMarks = tx.marks ?? tx.getSelectionMarks() ?? {};
        const marks = {
          ...currentMarks,
          [key]: schema.mergeTextPropertyAt(
            key,
            currentMarks[key],
            value,
            currentPath,
            root
          ),
        };

        tx.setMarks(marks);
      }
    });
  });
};
