import { createScopedAnchor } from '../core/anchor';
import { getEditorSchema } from '../core/editor-runtime';
import {
  getChildren as editorGetChildren,
  isBlock as editorIsBlock,
} from '../core/editor-static-api';
import { refuseVetoedWrite } from '../core/node-write-veto';
import {
  hasNonWritableDescendant,
  isElementNonWritable,
} from '../core/non-writable';
import { getActiveUpdateRoot } from '../core/owner-store';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { preservesSelectionForExplicitTarget } from '../core/update-root-selection';
import { withoutPlacement } from '../core/view-carets';
import { node as getNode } from '../editor/node';
import { nodes as getNodes } from '../editor/nodes';
import {
  type Ancestor,
  LocationApi,
  NodeApi,
  RangeApi,
  SelectionApi,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { type Path, PathApi } from '../interfaces/path';
import type {
  NodeLiftNodesOptions,
  NodeMutationMethods,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { deselect } from '../transforms-selection/deselect';
import { matchPath } from '../utils/match-path';
import { normalizeNodeMatch } from '../utils/node-match';

const getChildren = (editor: Editor, node: Ancestor) =>
  NodeApi.isEditor(node) ? editorGetChildren(editor) : node.children;

export const liftNodes = ((
  editor: Editor,
  options: NodeLiftNodesOptions = {}
) => {
  const liftNodeAtPath = (path: Path) => {
    const [node] = getNode(editor, path);

    if (!NodeApi.isElement(node)) {
      return;
    }

    if (path.length < 2) {
      return;
    }

    const parentPath = path.slice(0, -1);
    const [parent] = getNode(editor, parentPath);

    if (NodeApi.isText(parent)) {
      return;
    }

    const index = getDefined(path.at(-1));
    const childCount = getChildren(editor, parent).length;
    const parentIndex = getDefined(parentPath.at(-1));
    const destination =
      index === 0 && childCount > 1
        ? parentPath
        : [...parentPath.slice(0, -1), parentIndex + 1];

    if (
      !getEditorSchema(editor).canPlaceAtPath(destination, [node], {
        removing: childCount === 1 ? [parentIndex] : [],
        root: getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY,
      })
    ) {
      return;
    }
    const activeRoot = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
    const splitsOrRemovesParent = index === 0 || index < childCount - 1;
    const liftedIsNonWritable = hasNonWritableDescendant(editor, node, false);

    if (
      NodeApi.isElement(parent) &&
      (splitsOrRemovesParent ||
        liftedIsNonWritable ||
        isElementNonWritable(editor, parent, { includeReadOnly: false }))
    ) {
      refuseVetoedWrite(editor, {
        kind: 'unwrap',
        node: parent,
        path: parentPath,
        root: activeRoot,
      });
    }

    // The lifted node keeps its tokens: the parent splits around it and the
    // piece that holds only it is unwrapped.
    const split = (at: number, keepParentProps: boolean) =>
      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.splitNode(
          root,
          parentPath,
          at,
          !keepParentProps && NodeApi.isElement(parent)
            ? getEditorSchema(editor).elementPropertiesForSplitAt(
                parent,
                parentPath,
                root
              )
            : NodeApi.extractProps(parent)
        )
      );

    if (index < childCount - 1) split(index + 1, index === 0);
    if (index > 0) split(index, false);
    applyBuiltDocumentChange(editor, (builder, root) =>
      builder.unwrapNode(
        root,
        index > 0 ? PathApi.next(parentPath) : parentPath
      )
    );
  };

  runEditorTransaction(editor, (tx) => {
    const target = tx.resolveTarget({ at: options.at });
    const selectionBefore = tx.getModelSelection();
    const mode = options.mode ?? 'lowest';
    const voids = options.voids ?? false;
    let match = normalizeNodeMatch(options.type, options.match);

    if (!target) {
      return;
    }

    if (SelectionApi.isNode(target)) {
      const pathAnchors = Array.from(
        getNodes(editor, { at: target, match, mode, voids }),
        ([, path]) =>
          createScopedAnchor(editor, path, {
            association: 'forward',
            deletion: 'drop',
          })
      );

      for (const pathAnchor of pathAnchors) {
        const path = pathAnchor.release();

        if (path) liftNodeAtPath(path);
      }
      return;
    }

    if (match != null || !LocationApi.isRange(target)) {
      if (match == null) {
        match = LocationApi.isPath(target)
          ? matchPath(editor, target)
          : (node) => NodeApi.isElement(node) && editorIsBlock(editor, node);
      }

      if (
        LocationApi.isPath(target) &&
        options.match == null &&
        options.type == null
      ) {
        liftNodeAtPath(target);

        if (selectionBefore == null) {
          withoutPlacement(editor, () => deselect(editor));
        }

        return;
      }

      const pathAnchors = Array.from(
        getNodes(editor, { at: target, match, mode, voids }),
        ([, path]) =>
          createScopedAnchor(editor, path, {
            association: 'forward',
            deletion: 'drop',
          })
      );

      for (const pathAnchor of pathAnchors) {
        const path = pathAnchor.release();

        if (path) {
          liftNodeAtPath(path);
        }
      }

      return;
    }

    const [start, end] = RangeApi.edges(target);
    const startChildPath = start.path.slice(0, -1);
    const endChildPath = end.path.slice(0, -1);
    const startParentPath = startChildPath.slice(0, -1);
    const endParentPath = endChildPath.slice(0, -1);

    if (
      startParentPath.length !== 1 ||
      endParentPath.length !== 1 ||
      PathApi.compare(startParentPath, endParentPath) !== 0
    ) {
      return;
    }

    const startIndex = startChildPath.at(-1);
    const endIndex = endChildPath.at(-1);

    if (startIndex == null || endIndex == null) {
      return;
    }

    const shouldSelect = !preservesSelectionForExplicitTarget(
      editor,
      options.at !== undefined
    );
    const anchor = createScopedAnchor(editor, target.anchor, {
      deletion: 'drop',
    });
    const focus = createScopedAnchor(editor, target.focus, {
      deletion: 'drop',
    });

    try {
      for (
        let childIndex = endIndex;
        childIndex >= startIndex;
        childIndex -= 1
      ) {
        liftNodeAtPath([...startParentPath, childIndex]);
      }
    } finally {
      const nextAnchor = anchor.release();
      const nextFocus = focus.release();

      if (shouldSelect && nextAnchor && nextFocus) {
        withoutPlacement(editor, () =>
          tx.setSelection(
            SelectionApi.text({ anchor: nextAnchor, focus: nextFocus })
          )
        );
      }
    }
  });
}) as NodeMutationMethods['liftNodes'];
