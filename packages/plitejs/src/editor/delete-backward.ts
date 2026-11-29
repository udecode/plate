import { createScopedAnchor } from '../core/anchor';
import { dispatchCommand } from '../core/command-registry';
import { type DeleteCommand, editorCommands } from '../core/editor-commands';
import {
  readPoint,
  runEditorTransaction,
  withEditorUpdateRootScope,
} from '../core/public-state';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { removeNodes } from '../transforms-node/remove-nodes';
import { deleteText } from '../transforms-text/delete-text';
import type { TextUnit } from '../types/types';
import type { WithEditorFirstArg } from '../utils/types';
import { refusesReadOnlyNodeSelection } from './element-read-only';

export const deleteNodeSelection = (
  editor: Editor,
  tx: {
    setSelection: (
      selection: ReturnType<typeof SelectionApi.text> | null
    ) => void;
  },
  selection: NodeSelection,
  direction: DeleteCommand['direction'],
  writesSelection = true
) => {
  if (refusesReadOnlyNodeSelection(editor, selection)) return;

  const root = selection.root ?? editor.read.view.root() ?? 'main';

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

export const applyDelete = (editor: Editor, command: DeleteCommand) => {
  runEditorTransaction(editor, (tx) => {
    const selection = tx.resolveTarget();

    if (SelectionApi.isNode(selection)) {
      deleteNodeSelection(editor, tx, selection, command.direction, true);
      return;
    }

    if (
      selection &&
      RangeApi.isRange(selection) &&
      RangeApi.isCollapsed(selection)
    ) {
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
