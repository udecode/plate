import type { DatabaseAdditions } from './BaseDatabasePlugin';
import {
  appendRows,
  applyRowValues,
  parseCell,
  parseStoredCells,
  writeTooBig,
} from './databaseCells';
import type {
  DatabaseHistoryError,
  DatabaseReplayRequest,
} from './databaseHistory';
import { applySchemaChange } from './databaseSchema';
import {
  type Cell,
  createDatabaseKey,
  type DatabaseLayout,
  DatabaseModelError,
  type DatabaseProperties,
  type DatabaseRow,
  type DatabaseRowTemplate,
  type DatabaseRowValues,
  type DatabaseSnapshot,
  type DatabaseSummary,
  type DatabaseView,
  isStorableText,
  MAX_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_VIEWS,
  type SchemaChange,
  type ValueProperty,
} from './databaseTypes';
import {
  addDatabaseSnapshotView,
  archiveDatabaseSnapshotRows,
  type DatabaseViewPatch,
  emptyViewConfig,
  removeDatabaseSnapshotView,
  reorderDatabaseSnapshotRows,
  reorderDatabaseSnapshotViews,
  updateDatabaseSnapshotView,
} from './databaseViewConfig';

/** Structured error thrown by `MemoryDatabaseStore` for conflicts, missing records, or invalid writes. */
export class MemoryDatabaseStoreError extends Error {
  readonly code: 'CONFLICT' | 'INVALID' | 'NOT_FOUND';

  constructor(code: 'CONFLICT' | 'INVALID' | 'NOT_FOUND', message: string) {
    super(message);
    this.code = code;
    this.name = 'MemoryDatabaseStoreError';
  }
}

/** In-memory database repository supporting schema, view, row, and conflict-checked replay operations. */
export type MemoryDatabaseStore = {
  archiveRows: (databaseId: string, rowIds: readonly string[]) => boolean;
  changeSchema: (databaseId: string, change: SchemaChange) => boolean;
  classifyError: (error: unknown) => DatabaseHistoryError;
  createRowFromTemplate: (
    databaseId: string,
    templateId: string,
    overrides?: {
      cells?: Record<string, Cell | null>;
      title?: string | null;
    }
  ) => string | null;
  createTemplate: (
    databaseId: string,
    input: {
      name: string;
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
    }
  ) => DatabaseRowTemplate | null;
  createView: (
    databaseId: string,
    input: {
      layout: DatabaseLayout;
      groupBy?: string | null;
      name?: string | null;
    }
  ) => DatabaseView | null;
  deleteTemplate: (databaseId: string, templateId: string) => boolean;
  deleteView: (databaseId: string, viewId: string) => boolean;
  duplicateRows: (databaseId: string, rowIds: readonly string[]) => string[];
  duplicateView: (databaseId: string, viewId: string) => DatabaseView | null;
  getSnapshot: (databaseId: string) => DatabaseSnapshot | null;
  listSnapshots: () => readonly DatabaseSummary[];
  reorderRows: (
    databaseId: string,
    rowId: string,
    afterRowId: string | null
  ) => void;
  reorderViews: (databaseId: string, viewIds: readonly string[]) => void;
  replay: (request: DatabaseReplayRequest) => void;
  setSnapshot: (snapshot: DatabaseSnapshot) => void;
  setView: (
    databaseId: string,
    viewId: string,
    patch: DatabaseViewPatch
  ) => void;
  subscribe: (listener: () => void) => () => void;
  updateTemplate: (
    databaseId: string,
    templateId: string,
    patch: {
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    }
  ) => DatabaseRowTemplate | null;
  write: (
    databaseId: string,
    rows: readonly DatabaseRowValues[],
    additions?: DatabaseAdditions,
    reorder?: { afterRowId: string | null; rowId: string }
  ) => { old: DatabaseRowValues[] };
};

function validateRowValues(
  properties: DatabaseProperties,
  values: DatabaseRowValues
): DatabaseRowValues {
  let { title } = values;
  if (title !== undefined && title !== null) {
    if (
      typeof title !== 'string' ||
      title.length > MAX_TITLE_LENGTH ||
      !isStorableText(title)
    ) {
      throw new MemoryDatabaseStoreError('INVALID', 'Invalid row title.');
    }
    title ||= null;
  }

  let validatedCells: Record<string, Cell | null> | undefined;
  if (values.cells !== undefined) {
    const byId = new Map<string, ValueProperty>();
    for (let index = 1; index < properties.length; index += 1) {
      const property = properties[index];
      if (property.type !== 'title') byId.set(property.id, property);
    }

    validatedCells = {};
    for (const [key, raw] of Object.entries(values.cells)) {
      const property = byId.get(key);
      if (!property) {
        throw new MemoryDatabaseStoreError('INVALID', 'Unknown property.');
      }
      validatedCells[key] = parseCell(property, raw);
    }
  }

  return {
    rowId: values.rowId,
    ...(title !== undefined ? { title } : {}),
    ...(validatedCells !== undefined ? { cells: validatedCells } : {}),
  };
}

function rowMatchesExpect(
  row: DatabaseRow,
  expected: DatabaseRowValues
): boolean {
  if (
    expected.title !== undefined &&
    (row.title ?? null) !== (expected.title || null)
  ) {
    return false;
  }
  if (expected.cells) {
    for (const [key, value] of Object.entries(expected.cells)) {
      const current = row.cells[key] ?? null;
      const target =
        value === '' || (Array.isArray(value) && value.length === 0)
          ? null
          : value;
      if (JSON.stringify(current) !== JSON.stringify(target)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Validated in-memory database store implementing full schema, view, row,
 * and conflict-checked undo/redo replay semantics without a backend.
 */
export function createMemoryDatabaseStore(
  initial: readonly DatabaseSnapshot[] = []
): MemoryDatabaseStore {
  const snapshots = new Map<string, DatabaseSnapshot>();
  const trashedRows = new Map<string, Map<string, DatabaseRow>>();
  const listeners = new Set<() => void>();

  for (const snapshot of initial) {
    snapshots.set(snapshot.id, snapshot);
  }

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const commit = (next: DatabaseSnapshot) => {
    snapshots.set(next.id, next);
    emit();
  };

  return {
    archiveRows: (databaseId, rowIds) => {
      const current = snapshots.get(databaseId);
      if (!current) return false;
      const uniqueIds = [...new Set(rowIds)];
      if (uniqueIds.length === 0) return false;

      const trashBucket =
        trashedRows.get(databaseId) ?? new Map<string, DatabaseRow>();
      trashedRows.set(databaseId, trashBucket);
      for (const row of current.rows) {
        if (uniqueIds.includes(row.id)) trashBucket.set(row.id, row);
      }

      commit(archiveDatabaseSnapshotRows(current, uniqueIds));

      return true;
    },
    changeSchema: (databaseId, change) => {
      const current = snapshots.get(databaseId);
      if (!current) return false;

      const properties = applySchemaChange(current.properties, change);
      const nextViews = current.views.map((view) => {
        const updated = updateDatabaseSnapshotView(
          { ...current, properties },
          view.id,
          { configPatch: {} }
        ).views.find((candidate) => candidate.id === view.id);

        return updated ?? view;
      });

      commit({
        ...current,
        properties,
        views: [nextViews[0], ...nextViews.slice(1)],
      });

      return true;
    },
    classifyError: (error) => {
      if (error instanceof MemoryDatabaseStoreError) {
        if (error.code === 'NOT_FOUND') {
          return { kind: 'not_found', reason: error.message };
        }
        if (error.code === 'CONFLICT') {
          return { kind: 'conflict', reason: error.message };
        }

        return { kind: 'blocked', reason: error.message };
      }
      if (error instanceof DatabaseModelError) {
        return { kind: 'blocked', reason: error.message };
      }

      return { kind: 'error' };
    },
    createRowFromTemplate: (databaseId, templateId, overrides) => {
      const current = snapshots.get(databaseId);
      if (!current) return null;
      const template = current.templates?.find(
        (candidate) => candidate.id === templateId
      );
      if (!template) return null;

      const rowId = createDatabaseKey();
      const mergedCells: Record<string, Cell | null> = {
        ...template.cells,
        ...overrides?.cells,
      };
      const title =
        overrides?.title !== undefined ? overrides.title : template.name;
      const now = new Date();
      const created: DatabaseRow = {
        canOpen: true,
        cells: parseStoredCells(current.properties, mergedCells),
        createdAt: now,
        icon: template.icon,
        id: rowId,
        title: title || null,
        updatedAt: now,
      };

      commit({ ...current, rows: [...current.rows, created] });

      return rowId;
    },
    createTemplate: (databaseId, input) => {
      const current = snapshots.get(databaseId);
      if (!current) return null;
      const name = input.name.trim().slice(0, MAX_NAME_LENGTH);
      if (!name || !isStorableText(name)) return null;

      const existing = current.templates ?? [];
      const created: DatabaseRowTemplate = {
        cells: parseStoredCells(current.properties, input.cells ?? {}),
        icon: input.icon ?? null,
        id: createDatabaseKey(),
        ...(input.isDefault ? { isDefault: true } : {}),
        name,
      };
      const nextTemplates = input.isDefault
        ? [...existing.map((tpl) => ({ ...tpl, isDefault: false })), created]
        : [...existing, created];

      commit({ ...current, templates: nextTemplates });

      return created;
    },
    createView: (databaseId, input) => {
      const current = snapshots.get(databaseId);
      if (!current || current.views.length >= MAX_VIEWS) return null;

      const view: DatabaseView = {
        config: emptyViewConfig(),
        groupBy: input.groupBy ?? null,
        id: createDatabaseKey(),
        layout: input.layout,
        name: input.name ?? null,
        position: current.views.length,
      };
      commit(addDatabaseSnapshotView(current, view));

      return view;
    },
    deleteTemplate: (databaseId, templateId) => {
      const current = snapshots.get(databaseId);
      if (!current?.templates?.some((tpl) => tpl.id === templateId)) {
        return false;
      }

      commit({
        ...current,
        templates: current.templates.filter((tpl) => tpl.id !== templateId),
      });

      return true;
    },
    deleteView: (databaseId, viewId) => {
      const current = snapshots.get(databaseId);
      if (!current || current.views.length <= 1) return false;

      const next = removeDatabaseSnapshotView(current, viewId);
      if (next === current) return false;
      commit(next);

      return true;
    },
    duplicateRows: (databaseId, rowIds) => {
      const current = snapshots.get(databaseId);
      if (!current) return [];
      const uniqueIds = [...new Set(rowIds)];
      if (uniqueIds.length === 0) return [];

      const byId = new Map(current.rows.map((row) => [row.id, row]));
      const now = new Date();
      const created: DatabaseRow[] = [];
      for (const id of uniqueIds) {
        const source = byId.get(id);
        if (!source) continue;
        created.push({
          ...source,
          cells: { ...source.cells },
          createdAt: now,
          id: createDatabaseKey(),
          updatedAt: now,
        });
      }
      if (created.length === 0) return [];

      commit({ ...current, rows: [...current.rows, ...created] });

      return created.map((row) => row.id);
    },
    duplicateView: (databaseId, viewId) => {
      const current = snapshots.get(databaseId);
      if (!current || current.views.length >= MAX_VIEWS) return null;
      const source = current.views.find((view) => view.id === viewId);
      if (!source) return null;

      const view: DatabaseView = {
        ...source,
        config: {
          calculations: { ...source.config.calculations },
          ...(source.config.chartAggregate !== undefined
            ? { chartAggregate: source.config.chartAggregate }
            : {}),
          ...(source.config.chartGroupBy !== undefined
            ? { chartGroupBy: source.config.chartGroupBy }
            : {}),
          ...(source.config.chartType !== undefined
            ? { chartType: source.config.chartType }
            : {}),
          ...(source.config.chartValueBy !== undefined
            ? { chartValueBy: source.config.chartValueBy }
            : {}),
          columnWidths: { ...source.config.columnWidths },
          ...(source.config.datePropertyId !== undefined
            ? { datePropertyId: source.config.datePropertyId }
            : {}),
          filterMode: source.config.filterMode,
          filters: source.config.filters.map((rule) => ({
            ...rule,
            id: createDatabaseKey(),
          })),
          hiddenProperties: [...source.config.hiddenProperties],
          sorts: source.config.sorts.map((sort) => ({ ...sort })),
        },
        id: createDatabaseKey(),
        name: source.name ? `${source.name} copy` : null,
        position: current.views.length,
      };
      commit(addDatabaseSnapshotView(current, view));

      return view;
    },
    getSnapshot: (databaseId) => snapshots.get(databaseId) ?? null,
    listSnapshots: () =>
      [...snapshots.values()].map((snapshot) => ({
        icon: snapshot.icon,
        id: snapshot.id,
        title: snapshot.title,
        views: snapshot.views.map((view) => ({
          id: view.id,
          layout: view.layout,
          name: view.name,
        })),
      })),
    reorderRows: (databaseId, rowId, afterRowId) => {
      const current = snapshots.get(databaseId);
      if (!current) return;

      const next = reorderDatabaseSnapshotRows(current, rowId, afterRowId);
      if (next !== current) commit(next);
    },
    reorderViews: (databaseId, viewIds) => {
      const current = snapshots.get(databaseId);
      if (!current) return;

      const next = reorderDatabaseSnapshotViews(current, viewIds);
      if (next !== current) commit(next);
    },
    replay: (request) => {
      const current = snapshots.get(request.databaseId);
      if (!current) {
        throw new MemoryDatabaseStoreError(
          'NOT_FOUND',
          'Database is no longer available.'
        );
      }

      const byId = new Map(current.rows.map((row) => [row.id, row]));

      if (request.expect) {
        for (const expected of request.expect) {
          const existing = byId.get(expected.rowId);
          if (!existing) {
            throw new MemoryDatabaseStoreError(
              'NOT_FOUND',
              'Row is no longer available.'
            );
          }
          if (!rowMatchesExpect(existing, expected)) {
            throw new MemoryDatabaseStoreError(
              'CONFLICT',
              'someone else changed the same cells'
            );
          }
        }
      }

      const validatedUpdates = (request.rows ?? []).map((change) => {
        if (!byId.has(change.rowId)) {
          throw new MemoryDatabaseStoreError(
            'NOT_FOUND',
            'Row is no longer available.'
          );
        }

        return validateRowValues(current.properties, change);
      });

      const trashIds = new Set((request.trash ?? []).map((row) => row.rowId));
      for (const trashRow of request.trash ?? []) {
        const existing = byId.get(trashRow.rowId);
        if (!existing) {
          throw new MemoryDatabaseStoreError(
            'NOT_FOUND',
            'Row is no longer available.'
          );
        }
        if (!rowMatchesExpect(existing, trashRow)) {
          throw new MemoryDatabaseStoreError(
            'CONFLICT',
            'someone else changed the added row'
          );
        }
      }

      const validatedRestore = (request.restore ?? []).map((row) =>
        validateRowValues(current.properties, row)
      );

      const trashBucket =
        trashedRows.get(request.databaseId) ?? new Map<string, DatabaseRow>();
      trashedRows.set(request.databaseId, trashBucket);
      for (const id of trashIds) {
        const row = byId.get(id);
        if (row) trashBucket.set(id, row);
      }

      const now = new Date();
      let nextRows = current.rows.filter((row) => !trashIds.has(row.id));
      nextRows = applyRowValues(
        current.properties,
        nextRows,
        validatedUpdates,
        now
      );
      if (validatedRestore.length > 0) {
        nextRows = appendRows(
          current.properties,
          nextRows,
          validatedRestore,
          now
        );
        for (const restored of validatedRestore) {
          trashBucket.delete(restored.rowId);
        }
      }

      const nextSnapshot = { ...current, rows: nextRows };
      const { reorder } = request;
      const canReorder =
        reorder !== undefined &&
        nextRows.some((row) => row.id === reorder.rowId) &&
        (reorder.afterRowId === null ||
          nextRows.some((row) => row.id === reorder.afterRowId));
      commit(
        canReorder
          ? reorderDatabaseSnapshotRows(
              nextSnapshot,
              reorder.rowId,
              reorder.afterRowId
            )
          : nextSnapshot
      );
    },
    setSnapshot: (snapshot) => {
      commit(snapshot);
    },
    setView: (databaseId, viewId, patch) => {
      const current = snapshots.get(databaseId);
      if (!current) return;

      commit(updateDatabaseSnapshotView(current, viewId, patch));
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    updateTemplate: (databaseId, templateId, patch) => {
      const current = snapshots.get(databaseId);
      const existing = current?.templates ?? [];
      const target = existing.find((tpl) => tpl.id === templateId);
      if (!current || !target) return null;

      const nextName =
        patch.name !== undefined
          ? patch.name.trim().slice(0, MAX_NAME_LENGTH)
          : target.name;
      if (!nextName || !isStorableText(nextName)) return null;

      const updated: DatabaseRowTemplate = {
        ...target,
        ...(patch.cells !== undefined
          ? {
              cells: parseStoredCells(current.properties, {
                ...target.cells,
                ...patch.cells,
              }),
            }
          : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.isDefault !== undefined
          ? { isDefault: patch.isDefault }
          : {}),
        name: nextName,
      };
      const nextTemplates = existing.map((tpl) => {
        if (tpl.id === templateId) return updated;
        if (patch.isDefault === true) return { ...tpl, isDefault: false };

        return tpl;
      });

      commit({ ...current, templates: nextTemplates });

      return updated;
    },
    write: (
      databaseId,
      rows,
      { added = [], options = [] } = {},
      reorder?: { afterRowId: string | null; rowId: string }
    ) => {
      const current = snapshots.get(databaseId);
      if (!current) {
        throw new MemoryDatabaseStoreError(
          'NOT_FOUND',
          'Database is no longer available.'
        );
      }

      if (writeTooBig(databaseId, current.rows, rows, added)) {
        throw new MemoryDatabaseStoreError(
          'INVALID',
          'Too much to change at once.'
        );
      }

      let nextProperties = current.properties;
      for (const optionChange of options) {
        nextProperties = applySchemaChange(nextProperties, optionChange);
      }

      const existingById = new Map(current.rows.map((row) => [row.id, row]));
      const seenWriteIds = new Set<string>();
      const validatedRows: DatabaseRowValues[] = [];
      const oldValues: DatabaseRowValues[] = [];

      for (const change of rows) {
        if (seenWriteIds.has(change.rowId)) {
          throw new MemoryDatabaseStoreError('INVALID', 'Duplicate row write.');
        }
        seenWriteIds.add(change.rowId);

        const existing = existingById.get(change.rowId);
        if (!existing) {
          throw new MemoryDatabaseStoreError(
            'NOT_FOUND',
            'Row is no longer available.'
          );
        }

        const validated = validateRowValues(nextProperties, change);
        validatedRows.push(validated);
        oldValues.push({
          rowId: change.rowId,
          ...(validated.title !== undefined
            ? { title: existing.title ?? null }
            : {}),
          ...(validated.cells
            ? {
                cells: Object.fromEntries(
                  Object.keys(validated.cells).map((key) => [
                    key,
                    existing.cells[key] ?? null,
                  ])
                ),
              }
            : {}),
        });
      }

      const seenAddedIds = new Set<string>();
      const validatedAdded: DatabaseRowValues[] = [];

      for (const addedRow of added) {
        if (
          existingById.has(addedRow.rowId) ||
          seenAddedIds.has(addedRow.rowId)
        ) {
          throw new MemoryDatabaseStoreError(
            'INVALID',
            'Duplicate row identifier.'
          );
        }
        seenAddedIds.add(addedRow.rowId);
        validatedAdded.push(validateRowValues(nextProperties, addedRow));
      }

      const now = new Date();
      const updatedRows = appendRows(
        nextProperties,
        applyRowValues(nextProperties, current.rows, validatedRows, now),
        validatedAdded,
        now
      );

      const nextSnapshot = {
        ...current,
        properties: nextProperties,
        rows: updatedRows,
      };
      commit(
        reorder
          ? reorderDatabaseSnapshotRows(
              nextSnapshot,
              reorder.rowId,
              reorder.afterRowId
            )
          : nextSnapshot
      );

      return { old: oldValues };
    },
  };
}
