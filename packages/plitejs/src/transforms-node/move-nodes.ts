import { createScopedAnchor } from '../core/anchor';
import {
  getChildren as editorGetChildren,
  isBlock as editorIsBlock,
} from '../core/editor-static-api';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { node as getNode } from '../editor/node';
import { nodes as getNodes } from '../editor/nodes';
import { LocationApi, NodeApi, SelectionApi } from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import type {
  NodeMoveNodesOptions,
  NodeMutationMethods,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { refuseMemberCrossingNodes } from '../transforms-text/delete-text';
import { normalizeNodeMatch } from '../utils/node-match';

export const moveNodesInternal = (
  editor: Editor,
  options: NodeMoveNodesOptions,
  internal: Readonly<{ internalMove?: boolean }> = {}
) => {
  runEditorTransaction(editor, (tx) => {
    const { to, mode = 'lowest', voids = false } = options;
    const at = tx.resolveTarget({ at: options.at });
    let match = normalizeNodeMatch(options.type, options.match);

    if (!at) {
      return;
    }

    if (!SelectionApi.isNode(at) && match == null) {
      if (LocationApi.isPath(at)) {
        if (at.length !== 0) {
          const movingNode = getNode(editor, at)[0];
          const sameParentForwardMove =
            at.length === to.length &&
            at.at(-1) != null &&
            to.at(-1) != null &&
            PathApi.equals(at.slice(0, -1), to.slice(0, -1)) &&
            getDefined(at.at(-1)) < getDefined(to.at(-1));

          const effectiveTo = sameParentForwardMove
            ? [
                ...to.slice(0, -1),
                Math.min(
                  getDefined(to.at(-1)),
                  NodeApi.isEditor(getNode(editor, at.slice(0, -1))[0])
                    ? editorGetChildren(editor).length - 1
                    : (
                        getNode(editor, at.slice(0, -1))[0] as {
                          readonly children: readonly unknown[];
                        }
                      ).children.length - 1
                ),
              ]
            : to;

          applyBuiltDocumentChange(editor, (builder, root) =>
            builder.moveNode(root, at, effectiveTo, {
              ...(internal.internalMove ? { internalMove: true } : {}),
              preservesRepresentation:
                at.length === effectiveTo.length &&
                PathApi.equals(at.slice(0, -1), effectiveTo.slice(0, -1)) &&
                NodeApi.isElement(movingNode) &&
                editorIsBlock(editor, movingNode),
            })
          );
        }

        return;
      }

      match = (n) => NodeApi.isElement(n) && editorIsBlock(editor, n);
    }

    const entries = Array.from(getNodes(editor, { at, match, mode, voids }));

    refuseMemberCrossingNodes(editor, at, entries);
    const toAnchor = createScopedAnchor(editor, to, {
      association: 'forward',
      deletion: 'nearest',
    });
    const pathAnchors = entries.map(([, path]) =>
      createScopedAnchor(editor, path, {
        association: 'forward',
        deletion: 'drop',
      })
    );
    let followsDestination = false;

    for (const pathAnchor of pathAnchors) {
      const path = pathAnchor.release();
      const destination = toAnchor.resolve();
      const newPath =
        followsDestination && destination
          ? PathApi.next(destination)
          : destination;

      if (!path || !newPath || path.length === 0) {
        continue;
      }

      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.moveNode(root, path, newPath, {
          ...(internal.internalMove ? { internalMove: true } : {}),
        })
      );

      if (PathApi.isSibling(newPath, path) && PathApi.isAfter(newPath, path)) {
        followsDestination = true;
      }
    }

    toAnchor.release();
  });
};

export const moveNodes = ((editor: Editor, options: NodeMoveNodesOptions) => {
  moveNodesInternal(editor, options);
}) as NodeMutationMethods['moveNodes'];
