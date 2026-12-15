import { createScopedAnchor } from '../core/anchor';
import { dispatchCommand } from '../core/command-dispatch';
import { withEditorUpdateRootScope } from '../core/draft-selection';
import { type DeleteCommand, editorCommands } from '../core/editor-commands';
import { getEditorSchema } from '../core/editor-runtime';
import {
  above as editorAbove,
  hasPath as editorHasPath,
  void as editorVoid,
} from '../core/editor-static-api';
import { isGridStructureElement } from '../core/node-selection';
import { refuseVetoedWrite } from '../core/node-write-veto';
import { hasReadOnlyAncestorOrOwner } from '../core/non-writable';
import { getEditorUpdateRoot } from '../core/owner-store';
import { completeChildrenAt } from '../core/representation';
import { getChildren } from '../core/state-live-queries';
import { readPoint } from '../core/state-target-routing';
import { getEditorStateView } from '../core/state-view';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import { NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { moveNodesInternal } from '../transforms-node/move-nodes';
import { removeNodes } from '../transforms-node/remove-nodes';
import { deleteText } from '../transforms-text/delete-text';
import type { TextUnit } from '../types/types';
import type { WithEditorFirstArg } from '../utils/types';
import {
  refusesReadOnlyNodeSelection,
  refusesReadOnlyWrite,
} from './element-read-only';
import { node as editorNode } from './node';

const resolveFallbackSelectionAtPath = (
  editor: Editor,
  path: Path,
  edge: 'end' | 'start',
  root: string
): ReturnType<typeof SelectionApi.text> | NodeSelection | null => {
  const point = readPoint(editor, path, { edge });

  if (!point) return null;

  const voidEntry = editorVoid(editor, {
    at: point,
    mode: 'highest',
  });

  if (voidEntry) {
    const [voidNode, voidPath] = voidEntry;

    if (getEditorStateView(editor).nodes.isSelectable(voidNode)) {
      return SelectionApi.nodes([voidPath], {
        mode: 'block',
        ...(root !== 'main' ? { root } : {}),
      });
    }

    return null;
  }

  const rootedPoint = root !== 'main' ? { ...point, root } : point;

  return SelectionApi.text({ anchor: rootedPoint, focus: rootedPoint });
};

export const refusesGridStructureNodeSelection = (
  editor: Editor,
  selection: NodeSelection
): boolean => {
  const root = selection.root ?? getEditorUpdateRoot(editor);
  const schema = getEditorSchema(editor);

  return withEditorUpdateRootScope(editor, root, () => {
    const state = getEditorStateView(editor);

    return selection.paths.some((path) => {
      const entry = state.nodes.get(path);

      return !!entry && isGridStructureElement(schema, entry[0]);
    });
  });
};

export const deleteNodeSelection = (
  editor: Editor,
  tx: {
    setSelection: (
      selection: ReturnType<typeof SelectionApi.text> | NodeSelection | null
    ) => void;
  },
  selection: NodeSelection,
  direction: DeleteCommand['direction'],
  writesSelection = true
) => {
  if (
    refusesReadOnlyNodeSelection(editor, selection) ||
    refusesGridStructureNodeSelection(editor, selection)
  ) {
    return;
  }

  const root = selection.root ?? getEditorUpdateRoot(editor);

  withEditorUpdateRootScope(editor, root, () => {
    const { paths } = selection;
    const firstPath = paths[0];
    const lastPath = paths.at(-1);

    if (!firstPath || !lastPath) return;

    const previousPoint =
      writesSelection && PathApi.hasPrevious(firstPath)
        ? readPoint(editor, PathApi.previous(firstPath), { edge: 'end' })
        : undefined;
    const nextPoint = writesSelection
      ? readPoint(editor, PathApi.next(lastPath), {
          edge: 'start',
        })
      : undefined;
    const previousAnchor = previousPoint
      ? createScopedAnchor(editor, previousPoint, {
          association: 'backward',
          deletion: 'nearest',
        })
      : null;
    const nextAnchor = nextPoint
      ? createScopedAnchor(editor, nextPoint, {
          association: 'forward',
          deletion: 'nearest',
        })
      : null;

    for (const path of paths.toReversed()) {
      removeNodes(editor, { at: path });
    }

    if (!writesSelection) {
      previousAnchor?.release();
      nextAnchor?.release();
      return;
    }

    const candidates =
      direction === 'backward'
        ? [previousAnchor, nextAnchor]
        : [nextAnchor, previousAnchor];
    let fallbackPoint = null;

    for (const candidate of candidates) {
      if (!candidate) continue;

      fallbackPoint = candidate.release();
      if (fallbackPoint) break;
    }

    previousAnchor?.release();
    nextAnchor?.release();

    let fallbackSelection:
      | ReturnType<typeof SelectionApi.text>
      | NodeSelection
      | null = null;

    if (!fallbackPoint) {
      let containerPath = PathApi.parent(firstPath);

      while (containerPath.length > 0 && !NodeApi.has(editor, containerPath)) {
        containerPath = PathApi.parent(containerPath);
      }
      const containerNode =
        containerPath.length > 0 ? NodeApi.get(editor, containerPath) : null;
      const containerChildren =
        containerPath.length === 0
          ? getChildren(editor)
          : containerNode && ElementApi.isElement(containerNode)
            ? containerNode.children
            : null;

      if (containerChildren?.length === 0) {
        const site: Element[] = [];

        if (containerNode && ElementApi.isElement(containerNode)) {
          site.push(containerNode);
          for (const [ancestor] of NodeApi.ancestors(editor, containerPath, {
            reverse: true,
          })) {
            if (ElementApi.isElement(ancestor)) {
              site.push(ancestor);
            }
          }
        }

        const completed = completeChildrenAt(editor, site, [], root);

        if (completed.children.length > 0) {
          for (const [index, node] of completed.children.entries()) {
            applyBuiltDocumentChange(editor, (builder, targetRoot) =>
              builder.insertNode(targetRoot, [...containerPath, index], node)
            );
          }

          fallbackSelection = resolveFallbackSelectionAtPath(
            editor,
            [...containerPath, 0],
            'start',
            root
          );
        }
      }

      if (!fallbackPoint && !fallbackSelection && containerPath.length > 0) {
        let probe = containerPath;

        while (probe.length > 0 && !fallbackSelection) {
          const prevCandidate = PathApi.hasPrevious(probe)
            ? resolveFallbackSelectionAtPath(
                editor,
                PathApi.previous(probe),
                'end',
                root
              )
            : null;
          const nextCandidate = editorHasPath(editor, PathApi.next(probe))
            ? resolveFallbackSelectionAtPath(
                editor,
                PathApi.next(probe),
                'start',
                root
              )
            : null;
          const ordered =
            direction === 'backward'
              ? [prevCandidate, nextCandidate]
              : [nextCandidate, prevCandidate];

          fallbackSelection = ordered.find(Boolean) ?? null;
          probe = PathApi.parent(probe);
        }
      }
    }

    if (fallbackSelection) {
      tx.setSelection(fallbackSelection);
      return;
    }

    const rootedFallbackPoint =
      fallbackPoint && root !== 'main'
        ? { ...fallbackPoint, root }
        : fallbackPoint;

    tx.setSelection(
      rootedFallbackPoint
        ? SelectionApi.text({
            anchor: rootedFallbackPoint,
            focus: rootedFallbackPoint,
          })
        : null
    );
  });
};

const withRootPoint = (point: Point, root: string): Point =>
  root !== 'main' ? { ...point, root } : point;

const pointEqualsInRoot = (point: Point | undefined, target: Point) =>
  !!point &&
  point.offset === target.offset &&
  PathApi.equals(point.path, target.path);

const tryApplyBlockVoidBoundaryDelete = (
  editor: Editor,
  tx: {
    setSelection: (
      selection: ReturnType<typeof SelectionApi.text> | null
    ) => void;
  },
  selection: Range
): boolean => {
  if (refusesReadOnlyWrite(editor, selection)) return false;

  const root = selection.anchor.root ?? getEditorUpdateRoot(editor);

  return withEditorUpdateRootScope(editor, root, () => {
    const schema = getEditorSchema(editor);
    const localAnchor: Point = {
      offset: selection.anchor.offset,
      path: selection.anchor.path,
    };
    const block = editorAbove(editor, {
      at: localAnchor,
      match: (candidate): candidate is Element =>
        NodeApi.isElement(candidate) && schema.isBlock(candidate),
      mode: 'highest',
      voids: true,
    });

    if (
      !block ||
      !PathApi.hasPrevious(block[1]) ||
      !pointEqualsInRoot(
        readPoint(editor, block[1], { edge: 'start' }),
        localAnchor
      ) ||
      NodeApi.string(block[0]) !== '' ||
      schema.isReadOnly(block[0]) ||
      hasReadOnlyAncestorOrOwner(editor, block[1], root)
    ) {
      return false;
    }

    const previousPath = PathApi.previous(block[1]);

    if (!editorHasPath(editor, previousPath)) return false;

    const [previous] = editorNode(editor, previousPath);
    const point = readPoint(editor, previousPath, { edge: 'start' });

    if (
      !point ||
      !NodeApi.isElement(previous) ||
      !schema.isBlock(previous) ||
      !schema.isVoid(previous) ||
      !getEditorStateView(editor).nodes.isSelectable(previous)
    ) {
      return false;
    }

    removeNodes(editor, { at: block[1] });
    const target = withRootPoint(point, root);

    tx.setSelection(SelectionApi.text({ anchor: target, focus: target }));

    return true;
  });
};

const tryApplyLeadingInlineVoidBoundaryDelete = (
  editor: Editor,
  tx: {
    setSelection: (
      selection: ReturnType<typeof SelectionApi.text> | null
    ) => void;
  },
  selection: Range
): boolean => {
  if (
    selection.anchor.offset !== 0 ||
    refusesReadOnlyWrite(editor, selection)
  ) {
    return false;
  }

  const root = selection.anchor.root ?? getEditorUpdateRoot(editor);

  return withEditorUpdateRootScope(editor, root, () => {
    const schema = getEditorSchema(editor);
    const localPoint: Point = {
      offset: selection.anchor.offset,
      path: selection.anchor.path,
    };
    const isInlineVoidAt = (at: Path | Point) => {
      const node = PathApi.isPath(at)
        ? editorHasPath(editor, at)
          ? editorNode(editor, at)[0]
          : undefined
        : editorAbove(editor, {
            at,
            match: (candidate): candidate is Element =>
              NodeApi.isElement(candidate) &&
              schema.isInline(candidate) &&
              schema.isVoid(candidate),
            mode: 'lowest',
            voids: true,
          })?.[0];

      return (
        !!node &&
        NodeApi.isElement(node) &&
        schema.isInline(node) &&
        schema.isVoid(node)
      );
    };
    const block = editorAbove(editor, {
      at: localPoint,
      match: (candidate): candidate is Element =>
        NodeApi.isElement(candidate) && schema.isBlock(candidate),
      mode: 'lowest',
      voids: true,
    });

    if (
      !block ||
      block[1].length !== 1 ||
      !PathApi.hasPrevious(block[1]) ||
      !pointEqualsInRoot(
        readPoint(editor, block[1], { edge: 'start' }),
        localPoint
      ) ||
      schema.isReadOnly(block[0]) ||
      schema.isIsolating(block[0]) ||
      hasReadOnlyAncestorOrOwner(editor, block[1], root)
    ) {
      return false;
    }

    const previousPath = PathApi.previous(block[1]);

    if (!editorHasPath(editor, previousPath)) return false;

    const [previous] = editorNode(editor, previousPath);
    const nextSiblingPath = PathApi.next(localPoint.path);

    if (
      !NodeApi.isElement(previous) ||
      !schema.isBlock(previous) ||
      schema.isVoid(previous) ||
      schema.isReadOnly(previous) ||
      schema.isIsolating(previous) ||
      hasReadOnlyAncestorOrOwner(editor, previousPath, root) ||
      (!isInlineVoidAt(localPoint) && !isInlineVoidAt(nextSiblingPath))
    ) {
      return false;
    }

    const firstChild = block[0].children[0];
    const sourceChildIndex =
      localPoint.path.length === block[1].length + 1 &&
      localPoint.path.at(-1) === 0 &&
      NodeApi.isText(firstChild) &&
      firstChild.text === ''
        ? 1
        : 0;
    const childrenToMove = block[0].children.slice(sourceChildIndex);

    if (childrenToMove.some((child) => !schema.canContain(previous, child))) {
      return false;
    }

    const previousEnd = readPoint(editor, previousPath, { edge: 'end' });

    if (!previousEnd) return false;

    refuseVetoedWrite(editor, {
      kind: 'unwrap',
      node: block[0],
      path: block[1],
      root,
    });

    const insertIndex = previous.children.length;
    const sourcePath = [...block[1], sourceChildIndex];

    for (let index = 0; index < childrenToMove.length; index++) {
      moveNodesInternal(
        editor,
        {
          at: sourcePath,
          to: [...previousPath, insertIndex + index],
          voids: true,
        },
        { internalMove: true }
      );
    }
    removeNodes(editor, { at: block[1], voids: true });
    const target = withRootPoint(previousEnd, root);

    tx.setSelection(SelectionApi.text({ anchor: target, focus: target }));

    return true;
  });
};

export const applyDelete = (editor: Editor, command: DeleteCommand) => {
  runEditorTransaction(editor, (tx) => {
    const selection = tx.resolveTarget();

    if (SelectionApi.isNode(selection)) {
      deleteNodeSelection(editor, tx, selection, command.direction, true);
      return;
    }

    if (
      SelectionApi.isGrid(selection) ||
      SelectionApi.isMultiRange(selection)
    ) {
      deleteText(editor, {
        unit: command.unit,
        reverse: command.direction === 'backward',
      });
      return;
    }

    if (
      selection &&
      RangeApi.isRange(selection) &&
      RangeApi.isCollapsed(selection)
    ) {
      if (
        command.direction === 'backward' &&
        command.unit === 'character' &&
        (tryApplyLeadingInlineVoidBoundaryDelete(editor, tx, selection) ||
          tryApplyBlockVoidBoundaryDelete(editor, tx, selection))
      ) {
        return;
      }

      deleteText(editor, {
        unit: command.unit,
        reverse: command.direction === 'backward',
      });
    }
  });
};

export const deleteBackward: WithEditorFirstArg<(unit: TextUnit) => void> = (
  editor,
  unit
) => {
  dispatchCommand(editor, editorCommands.delete, {
    direction: 'backward',
    unit,
  });
};
