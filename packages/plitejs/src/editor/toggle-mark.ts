import { jsonEqual } from '../core/change/json';
import {
  getSelectionRoot,
  withEditorRootChildren,
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from '../core/draft-selection';
import { getEditorSchema } from '../core/editor-runtime';
import { readEditor, runEditorTransaction } from '../core/transaction-runner';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { NodeApi } from '../interfaces/node';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { stripLocationRoots } from '../internal/root-location';
import { applyAddMark } from './add-mark';
import { isWritableMarkLeaf } from './element-read-only';
import { node as editorNode } from './node';
import { applyRemoveMark } from './remove-mark';

export const applyToggleMark = (
  editor: Editor,
  key: string,
  value?: unknown
) => {
  const nextValue = value === undefined ? true : value;
  const isActive = (stored: unknown) => jsonEqual(stored, nextValue);

  runEditorTransaction(editor, (tx) => {
    const selection = tx.resolveTarget();

    if (!selection) return;

    if (
      SelectionApi.isNode(selection) ||
      SelectionApi.isGrid(selection) ||
      SelectionApi.isMultiRange(selection)
    ) {
      const schema = getEditorSchema(editor);
      const root = getSelectionRoot(editor, selection);
      const entries = withTransactionSpecDraftRead(editor, () =>
        withEditorRootChildren(editor, root, () =>
          readEditor(editor, (state) =>
            state.selection
              .ranges()
              .flatMap((range) => {
                if (
                  SelectionApi.isMultiRange(selection) &&
                  RangeApi.isCollapsed(range)
                ) {
                  return [];
                }

                return state.nodes.toArray({
                  at: range,
                  match: NodeApi.isText,
                  voids: true,
                });
              })
              .filter(([, path]) => isWritableMarkLeaf(editor, path, root, key))
          )
        )
      );
      if (entries.length === 0) return;
      if (entries.every(([node]) => isActive(node[key as keyof typeof node]))) {
        applyRemoveMark(editor, key);
        return;
      }

      const removeKeys = new Set<string>();

      for (const [node, path] of entries) {
        const marks = Object.fromEntries(
          Object.entries(node).filter(([mark]) => mark !== 'text')
        );
        const canonical = schema.canonicalizeTextPropertiesAt(
          { ...marks, [key]: nextValue },
          path,
          root,
          key
        );

        for (const mark of Object.keys(marks)) {
          if (!Object.hasOwn(canonical, mark)) removeKeys.add(mark);
        }
      }
      for (const mark of removeKeys) applyRemoveMark(editor, mark);
      applyAddMark(editor, key, nextValue);
      return;
    }

    if (!RangeApi.isRange(selection)) return;

    const schema = getEditorSchema(editor);
    const root = getSelectionRoot(editor, selection);
    let { marks } = tx;
    let canonicalPath = selection.focus.path;

    if (RangeApi.isExpanded(selection)) {
      const [rawStart, rawEnd] = RangeApi.edges(stripLocationRoots(selection));
      const firstEligible = withTransactionSpecDraftRead(editor, () =>
        withEditorRootChildren(editor, root, () =>
          readEditor(editor, (state) => {
            let start = rawStart;
            const startEnd = state.points.end(start.path);

            if (
              startEnd &&
              start.offset === startEnd.offset &&
              PathApi.equals(start.path, startEnd.path)
            ) {
              const after = state.points.after(start);

              if (after) start = stripLocationRoots(after);
            }

            return state.nodes.find({
              at: { anchor: start, focus: rawEnd },
              match: (node, path) => {
                if (!NodeApi.isText(node)) return false;
                if (
                  rawEnd.offset === 0 &&
                  PathApi.equals(path, rawEnd.path) &&
                  !PathApi.equals(start.path, rawEnd.path)
                ) {
                  return false;
                }

                return isWritableMarkLeaf(editor, path, root, key);
              },
              voids: true,
            });
          })
        )
      );

      if (!firstEligible) return;

      const [firstNode, firstPath] = firstEligible;

      if (!marks && NodeApi.isText(firstNode)) {
        const { text: _text, ...rest } = firstNode;

        marks = rest;
      }
      canonicalPath = firstPath;
    } else {
      const [, currentPath] = withEditorUpdateRootScope(editor, root, () =>
        editorNode(editor, selection)
      );

      if (!isWritableMarkLeaf(editor, currentPath, root, key)) return;
      if (!marks) {
        marks = tx.getSelectionMarks();
      }
    }

    if (isActive(marks?.[key])) {
      applyRemoveMark(editor, key);
    } else {
      const canonical = schema.canonicalizeTextPropertiesAt(
        { ...marks, [key]: nextValue },
        canonicalPath,
        root,
        key
      );

      Object.keys(marks ?? {}).forEach((mark) => {
        if (!Object.hasOwn(canonical, mark)) applyRemoveMark(editor, mark);
      });
      applyAddMark(editor, key, nextValue);
    }
  });
};
