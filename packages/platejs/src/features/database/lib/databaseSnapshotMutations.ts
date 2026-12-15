import { appendRows, applyRowValues } from './databaseCells';
import type {
  DatabaseRow,
  DatabaseRowTemplate,
  DatabaseRowValues,
  DatabaseSnapshot,
} from './databaseTypes';
import { reorderDatabaseSnapshotRows } from './databaseViewConfig';

export type SnapshotRowReorder = {
  afterRowId: string | null;
  beforeAfterRowId: string | null;
  rowId: string;
};

/** Compute a reversible row reorder step for an existing or newly added row. */
export function computeStepReorder(
  rows: readonly DatabaseRow[],
  added: readonly DatabaseRowValues[],
  reorder?: { afterRowId: string | null; rowId: string }
): SnapshotRowReorder | undefined {
  if (!reorder || reorder.rowId === reorder.afterRowId) return undefined;

  const prevIdx = rows.findIndex((row) => row.id === reorder.rowId);
  if (prevIdx !== -1) {
    const beforeAfterRowId =
      prevIdx > 0 ? (rows[prevIdx - 1]?.id ?? null) : null;
    if (beforeAfterRowId === reorder.afterRowId) return undefined;

    return {
      afterRowId: reorder.afterRowId,
      beforeAfterRowId,
      rowId: reorder.rowId,
    };
  }

  if (!added.some((row) => row.rowId === reorder.rowId)) return undefined;

  const beforeAfterRowId = rows.at(-1)?.id ?? null;
  if (beforeAfterRowId === reorder.afterRowId) return undefined;

  return {
    afterRowId: reorder.afterRowId,
    beforeAfterRowId,
    rowId: reorder.rowId,
  };
}

/** Apply row updates, additions, removals, restores, and optional reorder to a snapshot. */
export function applySnapshotRowWrite(
  database: DatabaseSnapshot,
  input: {
    added?: readonly DatabaseRowValues[];
    reorder?: { afterRowId: string | null; rowId: string };
    restore?: readonly DatabaseRowValues[];
    rows?: readonly DatabaseRowValues[];
    trash?: readonly DatabaseRowValues[];
  },
  now = new Date()
): DatabaseSnapshot {
  const { properties } = database;
  const trashed = input.trash?.length
    ? new Set(input.trash.map((row) => row.rowId))
    : null;
  const baseRows = trashed
    ? database.rows.filter((row) => !trashed.has(row.id))
    : database.rows;
  const updatedRows = input.rows?.length
    ? applyRowValues(properties, baseRows, input.rows, now)
    : baseRows;
  const toAppend = [...(input.added ?? []), ...(input.restore ?? [])];
  const rows = toAppend.length
    ? appendRows(properties, updatedRows, toAppend, now)
    : updatedRows;
  const next = { ...database, rows };

  return input.reorder
    ? reorderDatabaseSnapshotRows(
        next,
        input.reorder.rowId,
        input.reorder.afterRowId
      )
    : next;
}

/** Insert or replace a template in a snapshot list, clearing competing defaults when needed. */
export function upsertTemplateInList(
  existing: readonly DatabaseRowTemplate[] | undefined,
  template: DatabaseRowTemplate
): DatabaseRowTemplate[] {
  const rest = (existing ?? []).filter((tpl) => tpl.id !== template.id);

  return template.isDefault
    ? [...rest.map((tpl) => ({ ...tpl, isDefault: false })), template]
    : [...rest, template];
}
