import { createScopedAnchor } from '../core/anchor';
import {
  getCurrentSelection,
  withEditorUpdateRootScope,
} from '../core/draft-selection';
import {
  isBlock as editorIsBlock,
  unhangRange as editorUnhangRange,
} from '../core/editor-static-api';
import { getChildren } from '../core/state-live-queries';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { withoutPlacement } from '../core/view-carets';
import { node as getNode } from '../editor/node';
import { nodes as getNodes } from '../editor/nodes';
import {
  LocationApi,
  NodeApi,
  PathApi,
  SelectionApi,
  type Location,
  type NodeSelection,
  type Path,
  type Span,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import type {
  NodeMutationMethods,
  NodeRemoveNodesOptions,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { refuseMemberCrossingNodes } from '../transforms-text/delete-text';
import { matchPath } from '../utils/match-path';
import { normalizeNodeMatch } from '../utils/node-match';

export const removeNodes = ((
  editor: Editor,
  options: NodeRemoveNodesOptions = {}
) => {
  const removeNodeSelection = (
    nodeSelection: NodeSelection,
    clearSelection: boolean
  ) => {
    const { paths, root } = nodeSelection;

    runEditorTransaction(editor, (tx) => {
      if (clearSelection) tx.setSelection(null);
      const run = () => {
        for (const path of paths.toReversed()) {
          removeNodes(editor, { ...options, at: path });
        }
      };

      if (root) {
        withEditorUpdateRootScope(editor, root, run);
      } else {
        run();
      }
    });
  };

  if (SelectionApi.isNode(options.at)) {
    removeNodeSelection(options.at, false);
    return;
  }

  const implicitSelection =
    options.at === undefined ? getCurrentSelection(editor) : null;

  if (SelectionApi.isNode(implicitSelection)) {
    removeNodeSelection(implicitSelection, true);
    return;
  }

  if (
    options.at !== undefined &&
    LocationApi.isPath(options.at) &&
    !LocationApi.isSpan(options.at) &&
    options.at.length > 0
  ) {
    const { at } = options;
    const [node] = getNode(editor, at);
    const pathMatch =
      normalizeNodeMatch(options.type, options.match) ?? matchPath(editor, at);

    if (pathMatch(node, at)) {
      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.removeNode(root, at)
      );
    }

    return;
  }

  runEditorTransaction(editor, (tx) => {
    const { hanging = false, voids = false, mode = 'lowest' } = options;
    let match = normalizeNodeMatch(options.type, options.match);
    const resolvedTarget = tx.resolveTarget({
      at: options.at,
    });
    if (SelectionApi.isNode(resolvedTarget)) return;
    let at: Location | Span | null | undefined = resolvedTarget;

    if (!at) {
      return;
    }

    if (LocationApi.isPath(at) && !LocationApi.isSpan(at) && at.length === 0) {
      if (match == null) {
        throw new Error('Cannot remove the editor root.');
      }

      const children = getChildren(editor);

      if (children.length === 0) {
        return;
      }

      at = [[0], [children.length - 1]];
    }

    if (!hanging && !LocationApi.isSpan(at) && LocationApi.isRange(at)) {
      at = editorUnhangRange(editor, at, { voids });
    }

    if (!LocationApi.isSpan(at) && LocationApi.isPath(at)) {
      const [node] = getNode(editor, at);
      const pathMatch = match ?? matchPath(editor, at);

      if (pathMatch(node, at)) {
        applyBuiltDocumentChange(editor, (builder, root) =>
          builder.removeNode(root, at)
        );
      }

      return;
    }

    if (match == null) {
      match = (n) => NodeApi.isElement(n) && editorIsBlock(editor, n);
    }

    const entries = Array.from(getNodes(editor, { at, match, mode, voids }));

    refuseMemberCrossingNodes(editor, at, entries);
    const selection =
      options.at === undefined ? getCurrentSelection(editor) : null;
    const selectionAnchor = SelectionApi.isText(selection)
      ? createScopedAnchor(editor, selection, { deletion: 'nearest' })
      : null;
    const releasedPaths = entries
      .map(([, path]) => path)
      .filter((path) => path.length > 0);

    if (releasedPaths.length === 1) {
      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.removeNode(root, releasedPaths[0])
      );
    } else if (releasedPaths.length > 1) {
      const ordered = [...releasedPaths].sort(PathApi.compare);
      const runs: Array<{
        children: readonly never[];
        index: number;
        path: Path;
        removeCount: number;
      }> = [];
      let lastKept: Path | null = null;

      for (const path of ordered) {
        if (lastKept && PathApi.isCommon(lastKept, path)) continue;
        lastKept = path;

        const parentPath = path.slice(0, -1);
        const index = getDefined(path.at(-1));
        const lastRun = runs.at(-1);

        if (
          lastRun &&
          PathApi.equals(lastRun.path, parentPath) &&
          lastRun.index + lastRun.removeCount === index
        ) {
          lastRun.removeCount += 1;
        } else {
          runs.push({
            children: [],
            index,
            path: parentPath,
            removeCount: 1,
          });
        }
      }

      if (runs.length === 1) {
        const only = runs[0];

        applyBuiltDocumentChange(editor, (builder, root) =>
          builder.replaceChildren(
            root,
            only.path,
            only.index,
            only.removeCount,
            []
          )
        );
      } else if (runs.length > 1) {
        applyBuiltDocumentChange(editor, (builder, root) =>
          builder.replaceChildRuns(root, runs)
        );
      }
    }

    if (selectionAnchor) {
      const resolved = selectionAnchor.release();

      withoutPlacement(editor, () =>
        tx.setSelection(resolved ? { ...selection, ...resolved } : null)
      );
    }
  });
}) as NodeMutationMethods['removeNodes'];
