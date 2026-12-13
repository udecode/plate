import {
  type EditorUpdateTransaction,
  type Point,
  type Selection,
  SelectionApi,
  type Value,
} from '..';
import { getInternalDocumentChangeRootKeys } from '../core/change/document-change';
import { getEditorDocumentValue } from '../core/document-revisions';
import { withEditorUpdateRootScope } from '../core/draft-selection';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { withLandedMarks } from '../core/selection-protocol';
import { getUpdateView } from '../core/transaction-view';
import type { AnyEditor } from '../interfaces/editor';
import type { Batch } from './history';

const clonePoint = (point: Point, root?: string): Point => {
  const nextRoot = point.root ?? root;

  return {
    offset: point.offset,
    path: [...point.path],
    ...(nextRoot && nextRoot !== MAIN_ROOT_KEY ? { root: nextRoot } : {}),
  };
};

export const cloneSelection = (
  selection: Selection,
  root?: string
): Selection => {
  if (!selection) return null;

  switch (selection.kind) {
    case 'node': {
      const selectionRoot = selection.root ?? root;

      return SelectionApi.nodes(selection.paths, {
        anchorPath: selection.anchorPath,
        focusPath: selection.focusPath,
        mode: selection.mode,
        ...(selectionRoot && selectionRoot !== MAIN_ROOT_KEY
          ? { root: selectionRoot }
          : {}),
      });
    }

    case 'grid': {
      const selectionRoot = selection.root ?? root;

      return SelectionApi.grid({
        anchorCellPath: selection.anchorCellPath,
        focusCellPath: selection.focusCellPath,
        ...(selectionRoot && selectionRoot !== MAIN_ROOT_KEY
          ? { root: selectionRoot }
          : {}),
      });
    }

    case 'multi-range': {
      return Object.freeze({
        ...selection,
        ranges: Object.freeze(
          selection.ranges.map((range) =>
            Object.freeze({
              anchor: clonePoint(range.anchor, root),
              focus: clonePoint(range.focus, root),
            })
          )
        ) as typeof selection.ranges,
      });
    }

    case 'record': {
      return SelectionApi.records(selection.recordSet, selection.ids, {
        anchorId: selection.anchorId,
        focusId: selection.focusId,
      });
    }

    case 'text': {
      return {
        ...selection,
        anchor: clonePoint(selection.anchor, root),
        focus: clonePoint(selection.focus, root),
      };
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const getBatchRoots = <V extends Value>(batch: Batch<V>) =>
  new Set([
    ...getInternalDocumentChangeRootKeys(batch.change),
    ...batch.change.createRoots,
    ...batch.change.deleteRoots,
  ]);

const getBatchChangeRoot = <V extends Value>(
  batch: Batch<V>
): string | undefined => {
  const roots = [...getBatchRoots(batch)];

  return roots.length === 1 ? roots[0] : undefined;
};

const getHistoricSelectionRoot = <V extends Value>(
  batch: Batch<V>,
  target: 'after' | 'before' = 'before'
): string | undefined => {
  const selection =
    target === 'before' ? batch.selectionBefore : batch.selectionAfter;
  const explicitRoot = SelectionApi.root(selection);

  if (explicitRoot) return explicitRoot;
  if (selection == null) return getBatchChangeRoot(batch);

  return target === 'before'
    ? (batch.selectionBeforeRoot ?? MAIN_ROOT_KEY)
    : (batch.selectionAfterRoot ?? MAIN_ROOT_KEY);
};

const batchHasRoot = <V extends Value>(batch: Batch<V>, root: string) =>
  getBatchRoots(batch).has(root);

export const shouldPreserveHistoricDOMSelection = <V extends Value>(
  root: string,
  batch: Batch<V>
) => !batch.change.empty && !batchHasRoot(batch, root);

export const shouldRestoreHistoricSelection = <V extends Value>(
  root: string,
  caretRoot: string | undefined,
  batch: Batch<V>,
  target: 'after' | 'before'
) => {
  const targetSelection =
    target === 'before' ? batch.selectionBefore : batch.selectionAfter;
  const otherSelection =
    target === 'before' ? batch.selectionAfter : batch.selectionBefore;

  if (
    (SelectionApi.isRecord(targetSelection) ||
      SelectionApi.isRecord(otherSelection)) &&
    getBatchRoots(batch).size === 0
  ) {
    return (getHistoricSelectionRoot(batch, target) ?? MAIN_ROOT_KEY) === root;
  }

  if (batch.change.empty) {
    return (
      batch.effects.length === 0 &&
      (getHistoricSelectionRoot(batch, target) ?? MAIN_ROOT_KEY) === root
    );
  }

  const historicRoot = getHistoricSelectionRoot(batch, target);

  if (historicRoot === root && batchHasRoot(batch, root)) return true;
  if (
    historicRoot === undefined ||
    caretRoot === undefined ||
    batch.change.deleteRoots.has(historicRoot)
  ) {
    return false;
  }

  const caretRootGoes = batch.change.deleteRoots.has(caretRoot);
  const stepPlacedCaret = caretRoot !== root && batchHasRoot(batch, caretRoot);
  const createdHistoricRoot =
    target === 'after' &&
    batch.change.createRoots.has(historicRoot) &&
    (batchHasRoot(batch, caretRoot) ||
      caretRoot === getHistoricSelectionRoot(batch, 'before'));

  return caretRootGoes || stepPlacedCaret || createdHistoricRoot;
};

export const readHistoricSelection = <V extends Value>(
  editor: AnyEditor,
  batch: Batch<V>,
  target: 'after' | 'before'
) => {
  const selection =
    target === 'before' ? batch.selectionBefore : batch.selectionAfter;
  const root =
    getHistoricSelectionRoot(batch, target) ??
    SelectionApi.root(selection) ??
    MAIN_ROOT_KEY;
  const owner = getEditorRuntimeOwner(editor);
  const cloned = cloneSelection(selection, root);

  return Object.freeze({
    root,
    selection:
      SelectionApi.isText(cloned) && cloned.marks
        ? withLandedMarks(owner, cloned, getEditorDocumentValue(owner), root)
        : cloned,
  });
};

export const restoreHistoricSelection = <V extends Value>(
  editor: AnyEditor,
  tx: Pick<EditorUpdateTransaction<V>, 'selection'>,
  batch: Batch<V>,
  viewRoot: string,
  target: 'after' | 'before'
) => {
  const { root, selection } = readHistoricSelection(editor, batch, target);

  if (root === viewRoot) {
    tx.selection.set(selection);
    return;
  }

  const owner = getEditorRuntimeOwner(editor);

  withEditorUpdateRootScope(owner, root, () => {
    getUpdateView(owner).selection.set(selection);
  });
};
