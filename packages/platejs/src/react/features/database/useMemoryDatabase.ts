import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { HistoryPlugin } from '../../../core';
import { isEditorLensView } from '../../../facade';
import {
  createDatabaseHistory,
  createDatabaseKey,
  type DatabaseData,
  type DatabaseEdit,
  type DatabaseHistory,
  type DatabaseSummary,
  databaseWriteEffect,
  type MemoryDatabaseStore,
} from '../../../features/database';
import { getEditorRuntimeOwner, useEditor } from '../../core';

const histories = new WeakMap<
  object,
  WeakMap<MemoryDatabaseStore, DatabaseHistory>
>();

const noop = () => {};

/** Optional editor, role, and callbacks for `useMemoryDatabase` and `createMemoryDatabaseHook`. */
export type UseMemoryDatabaseOptions = {
  notify?: (message: string) => void;
  openPage?: (pageId: string) => void;
};

function getOrCreateHistory(
  owner: object,
  store: MemoryDatabaseStore,
  notify: (message: string) => void
): DatabaseHistory {
  let byStore = histories.get(owner);
  if (!byStore) {
    byStore = new WeakMap();
    histories.set(owner, byStore);
  }
  const existing = byStore.get(store);
  if (existing) return existing;

  const history = createDatabaseHistory({
    apply: noop,
    classifyError: store.classifyError,
    isOnline: () => true,
    notify,
    queue: (_databaseId, task) => task(),
    send: (request) => {
      store.replay(request);

      return Promise.resolve();
    },
  });
  byStore.set(store, history);

  return history;
}

/**
 * SSR-safe React hook binding a `MemoryDatabaseStore` to `DatabasePlugin`,
 * including full editor undo/redo history recording and replay.
 */
export function useMemoryDatabase(
  store: MemoryDatabaseStore,
  databaseId: string,
  options?: UseMemoryDatabaseOptions
): DatabaseData {
  const editor = useEditor();
  // A lens view, such as a live deck slide, confines its runtime owner, so
  // its board keeps a history of its own.
  const owner = isEditorLensView(editor)
    ? editor
    : getEditorRuntimeOwner(editor);
  const notify = options?.notify ?? noop;
  const openPage = options?.openPage ?? noop;
  const history = getOrCreateHistory(owner, store, notify);

  const snapshot = useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot(databaseId),
    () => store.getSnapshot(databaseId)
  );

  useEffect(() => {
    const historyPlugin = editor.plugin(HistoryPlugin);

    if (!historyPlugin.installed) return undefined;

    return historyPlugin.api.register(databaseWriteEffect, {
      replay: history.replayWrite,
    });
  }, [editor, history]);

  const edit = useMemo<DatabaseEdit>(
    () => ({
      archiveRows: (rowIds) =>
        Promise.resolve(store.archiveRows(databaseId, rowIds)),
      changeSchema: (change) => {
        try {
          return store.changeSchema(databaseId, change);
        } catch (error) {
          if (error instanceof Error) notify(error.message);

          return false;
        }
      },
      createRowFromTemplate: (templateId, overrides) =>
        Promise.resolve(
          store.createRowFromTemplate(databaseId, templateId, overrides)
        ),
      createTemplate: (input) =>
        Promise.resolve(store.createTemplate(databaseId, input)),
      createView: (input) =>
        Promise.resolve(store.createView(databaseId, input)),
      deleteTemplate: (templateId) =>
        Promise.resolve(store.deleteTemplate(databaseId, templateId)),
      deleteView: (viewId) =>
        Promise.resolve(store.deleteView(databaseId, viewId)),
      duplicateRows: (rowIds) =>
        Promise.resolve(store.duplicateRows(databaseId, rowIds)),
      duplicateView: (viewId) =>
        Promise.resolve(store.duplicateView(databaseId, viewId)),
      reorderRows: (rowId, afterRowId) =>
        store.reorderRows(databaseId, rowId, afterRowId),
      reorderViews: (viewIds) => store.reorderViews(databaseId, viewIds),
      setView: (viewId, patch) => store.setView(databaseId, viewId, patch),
      updateTemplate: (templateId, patch) =>
        Promise.resolve(store.updateTemplate(databaseId, templateId, patch)),
      write: (rows, additions) => {
        const added = additions?.added ?? [];
        if (rows.length + added.length === 0) return false;

        try {
          const result = store.write(databaseId, rows, additions);
          history.record({
            editor,
            save: () => Promise.resolve(result),
            step: {
              added,
              after: rows,
              before: null,
              databaseId,
              target: 'after',
              writeId: createDatabaseKey(),
            },
          });

          return true;
        } catch (error) {
          if (error instanceof Error) notify(error.message);

          return false;
        }
      },
      writeAndReorder: (rows, reorderInput, additions) => {
        const added = additions?.added ?? [];
        if (rows.length + added.length === 0) return false;

        try {
          const prevRows = store.getSnapshot(databaseId)?.rows ?? [];
          const prevIdx = prevRows.findIndex(
            (row) => row.id === reorderInput.rowId
          );
          const beforeAfterRowId =
            prevIdx > 0 ? (prevRows[prevIdx - 1]?.id ?? null) : null;
          const stepReorder =
            prevIdx !== -1 &&
            reorderInput.rowId !== reorderInput.afterRowId &&
            beforeAfterRowId !== reorderInput.afterRowId
              ? {
                  afterRowId: reorderInput.afterRowId,
                  beforeAfterRowId,
                  rowId: reorderInput.rowId,
                }
              : undefined;
          const result = store.write(
            databaseId,
            rows,
            additions,
            stepReorder
              ? { afterRowId: stepReorder.afterRowId, rowId: stepReorder.rowId }
              : undefined
          );
          history.record({
            editor,
            save: () => Promise.resolve(result),
            step: {
              added,
              after: rows,
              before: null,
              databaseId,
              ...(stepReorder ? { reorder: stepReorder } : {}),
              target: 'after',
              writeId: createDatabaseKey(),
            },
          });

          return true;
        } catch (error) {
          if (error instanceof Error) notify(error.message);

          return false;
        }
      },
    }),
    [databaseId, editor, history, notify, store]
  );

  if (!snapshot) return { status: 'missing' };

  return {
    database: snapshot,
    edit: snapshot.role === 'owner' || snapshot.role === 'editor' ? edit : null,
    openPage,
    saving: false,
    status: 'ready',
  };
}

/**
 * Create a stable `useDatabase` hook for `DatabasePlugin.configure({ initialState: { useDatabase } })`.
 * Construct once per store (outside render) so mounted blocks keep a stable hook identity.
 */
export function createMemoryDatabaseHook(
  store: MemoryDatabaseStore,
  options?: UseMemoryDatabaseOptions
): (databaseId: string) => DatabaseData {
  return function useBoundMemoryDatabase(databaseId: string) {
    return useMemoryDatabase(store, databaseId, options);
  };
}

/**
 * Create a stable `useDatabaseList` hook for `DatabasePlugin.configure({ initialState: { useDatabaseList } })`.
 */
export function createMemoryDatabaseListHook(
  store: MemoryDatabaseStore
): () => readonly DatabaseSummary[] {
  let cached: readonly DatabaseSummary[] = store.listSnapshots();
  let cachedKey = JSON.stringify(cached);

  const getSnapshot = () => {
    const next = store.listSnapshots();
    const key = JSON.stringify(next);
    if (key !== cachedKey) {
      cached = next;
      cachedKey = key;
    }

    return cached;
  };

  return function useBoundMemoryDatabaseList() {
    return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
  };
}
