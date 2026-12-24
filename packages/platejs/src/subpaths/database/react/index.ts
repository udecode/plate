import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { historyRecord, historyRegister, nodesSet } from '../../../core';
import {
  BaseDatabasePlugin,
  type BaseDatabasePluginState,
  type BoardProperty,
  type Cell,
  DATABASE_REPLAY_TAG_PREFIX,
  type DatabaseAdditions,
  type DatabaseData,
  type DatabaseEdit,
  type DatabaseHistoryError,
  type DatabaseLayout,
  type DatabaseProperties,
  type DatabaseReplayRequest,
  type DatabaseRow,
  type DatabaseRowTemplate,
  type DatabaseRowValues,
  type DatabaseSnapshot,
  type DatabaseSummary,
  type DatabaseView,
  type DatabaseViewPatch,
  type DatabaseWriteStep,
  databaseWriteEffect,
  type FilterOperator,
  type FilterRule,
  type GroupableProperty,
  type SchemaChange,
  type ValueType,
  type ViewConfig,
  type ViewConfigPatch,
} from '../../../features/database';
import { renderDatabaseStatic } from '../../../features/database/plugin';
import {
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useOptionalEditor,
  usePath,
} from '../../react';

const MISSING_DATABASE: DatabaseData = { status: 'missing' };
const useNoDatabase: (databaseId: string) => DatabaseData = () =>
  useMemo(() => MISSING_DATABASE, []);

const EMPTY_DATABASES: readonly DatabaseSummary[] = [];
const useNoDatabaseList: () => readonly DatabaseSummary[] = () =>
  useMemo(() => EMPTY_DATABASES, []);

const memorySnapshot = Symbol('memoryDatabaseSnapshot');

/** React plugin state supplying database data hooks and focus handoff tracking. */
export type DatabasePluginState = BaseDatabasePluginState & {
  entering: string | null;
  useDatabase: (databaseId: string) => DatabaseData;
  useDatabaseList: () => readonly DatabaseSummary[];
};

/** Options accepted by `DatabasePlugin.configure(...)`. */
export interface DatabasePluginOptions {
  readonly initialState?:
    | Partial<DatabasePluginState>
    | (() => Partial<DatabasePluginState>);
}

/**
 * React database block plugin adding the `useDatabase` data-source injection
 * hook, `useDatabaseList` linked-view picker hook, and focus handoff state onto `BaseDatabasePlugin`.
 */
export const DatabasePlugin = toReactPlugin<DatabasePluginOptions>(
  BaseDatabasePlugin as unknown as import('../../../core').PluginHandle<DatabasePluginOptions>,
  {
    initialState: (): DatabasePluginState => ({
      aiAutofill: null,
      entering: null,
      exportBaseUrl: null,
      exportSnapshots: null,
      useDatabase: useNoDatabase,
      useDatabaseList: useNoDatabaseList,
    }),
    renderStatic: (node: any, _childrenHtml: string, options: any) => {
      const { databaseId } = node;
      const rawInitialState = options?.initialState;
      const initialState = (
        typeof rawInitialState === 'function'
          ? rawInitialState()
          : rawInitialState
      ) as
        | {
            useDatabase?: {
              [memorySnapshot]?: MemoryDatabaseStoreLike['getSnapshot'];
            };
          }
        | undefined;
      const snapshot =
        typeof databaseId === 'string'
          ? initialState?.useDatabase?.[memorySnapshot]?.(databaseId)
          : null;
      return renderDatabaseStatic(node, snapshot);
    },
  }
);

const GROUPABLE_LAYOUTS = new Set<DatabaseLayout>([
  'board',
  'gallery',
  'list',
  'table',
]);

const MAX_FILTERS = 20;
const MAX_SORTS = 10;

const FIRST_FILTER_OPERATOR_BY_TYPE: Readonly<
  Record<'title' | ValueType, FilterOperator>
> = {
  checkbox: 'is_checked',
  'created-time': 'is',
  date: 'is',
  'edited-time': 'is',
  files: 'contains',
  'multi-select': 'contains',
  number: 'eq',
  person: 'contains',
  select: 'is',
  status: 'is',
  text: 'contains',
  title: 'contains',
  url: 'contains',
};

let nextKeyCounter = 1;
const createLocalKey = (): string => {
  const current = nextKeyCounter;
  nextKeyCounter += 1;
  return `dbv${Date.now().toString(36)}${current.toString(36)}`.slice(0, 16);
};

function isBoardProperty(
  property: DatabaseProperties[number] | undefined
): property is BoardProperty {
  return property?.type === 'select' || property?.type === 'status';
}

function isGroupableProperty(
  property: DatabaseProperties[number] | undefined
): property is GroupableProperty {
  return (
    property?.type === 'select' ||
    property?.type === 'status' ||
    property?.type === 'checkbox' ||
    property?.type === 'person'
  );
}

function resolveBoardProperty(
  properties: DatabaseProperties,
  view: DatabaseView
): BoardProperty | null {
  if (view.groupBy) {
    const match = properties.find((p) => p.id === view.groupBy);
    if (isBoardProperty(match)) return match;
  }
  const fallback = properties.find(
    (p): p is BoardProperty => p.type === 'status' || p.type === 'select'
  );
  return fallback ?? null;
}

function resolveGroupableProperty(
  properties: DatabaseProperties,
  view: DatabaseView
): GroupableProperty | null {
  if (!view.groupBy) return null;
  const match = properties.find((p) => p.id === view.groupBy);
  return isGroupableProperty(match) ? match : null;
}

function mergeLocalViewConfig(
  current: ViewConfig,
  patch: ViewConfigPatch
): ViewConfig {
  const nextWidths: Record<string, number> = { ...current.columnWidths };
  if (patch.columnWidths) {
    for (const [k, v] of Object.entries(patch.columnWidths)) {
      if (v === null) delete nextWidths[k];
      else nextWidths[k] = v;
    }
  }
  const nextCalcs: Record<string, ViewConfig['calculations'][string]> = {
    ...current.calculations,
  };
  if (patch.calculations) {
    for (const [k, v] of Object.entries(patch.calculations)) {
      if (v === null) delete nextCalcs[k];
      else nextCalcs[k] = v;
    }
  }
  return {
    ...current,
    ...(patch.chartAggregate !== undefined
      ? { chartAggregate: patch.chartAggregate }
      : {}),
    ...(patch.chartGroupBy !== undefined
      ? { chartGroupBy: patch.chartGroupBy }
      : {}),
    ...(patch.chartType !== undefined ? { chartType: patch.chartType } : {}),
    ...(patch.chartValueBy !== undefined
      ? { chartValueBy: patch.chartValueBy }
      : {}),
    ...(patch.datePropertyId !== undefined
      ? { datePropertyId: patch.datePropertyId }
      : {}),
    calculations: nextCalcs,
    columnWidths: nextWidths,
    filterMode: patch.filterMode ?? current.filterMode,
    filters: patch.filters ?? current.filters,
    hiddenProperties: patch.hiddenProperties ?? current.hiddenProperties,
    sorts: patch.sorts ?? current.sorts,
  };
}

function defaultFilterRuleForProperty(
  property: DatabaseProperties[number]
): FilterRule {
  const op = FIRST_FILTER_OPERATOR_BY_TYPE[property.type];
  return {
    id: createLocalKey(),
    op,
    propertyId: property.id,
    value:
      property.type === 'select' ||
      property.type === 'multi-select' ||
      property.type === 'status'
        ? (property.options[0]?.id ?? '')
        : '',
  };
}

function rowMatchesSearch(row: DatabaseRow, needle: string): boolean {
  if (!needle) return true;
  if (row.title && row.title.toLowerCase().includes(needle)) return true;
  for (const val of Object.values(row.cells)) {
    if (typeof val === 'string' && val.toLowerCase().includes(needle)) {
      return true;
    }
    if (typeof val === 'number' && String(val).includes(needle)) return true;
    if (
      Array.isArray(val) &&
      val.some((item) => item.toLowerCase().includes(needle))
    ) {
      return true;
    }
  }
  return false;
}

/** Inputs for `useDatabaseView` binding a database snapshot, block node, and persistence callbacks. */
export type UseDatabaseViewOptions = {
  data: DatabaseData;
  elementViewId?: string;
};

/**
 * Reusable headless view-controller hook for database blocks and pages:
 * manages active view selection, read-only local overrides, search, pinned
 * rows, filter/sort mutations, and queried rows.
 */
export function useDatabaseView({
  data,
  elementViewId,
}: UseDatabaseViewOptions) {
  const readOnly = useEditorReadOnly();
  const editor = useEditor();
  const path = usePath();
  const readyId = data.status === 'ready' ? data.database.id : null;
  const [lastReadyId, setLastReadyId] = useState<string | null>(readyId);
  const [localViewId, setLocalViewId] = useState<string | null>(null);
  const [localOverrides, setLocalOverrides] = useState<
    Record<string, ViewConfig>
  >({});
  const [localGroupBy, setLocalGroupBy] = useState<
    Readonly<Record<string, string | null>>
  >({});
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBarCollapsed, setFilterBarCollapsed] = useState(false);
  const [editingFilterId, setEditingFilterId] = useState<string | null>(null);
  const [pendingNewRowId, setPendingNewRowId] = useState<string | null>(null);
  const [pinnedRowIds, setPinnedRowIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  if (readyId !== null && readyId !== lastReadyId) {
    setLastReadyId(readyId);
    if (lastReadyId !== null) {
      setLocalViewId(null);
      setLocalOverrides({});
      setLocalGroupBy({});
      setSearchQuery('');
      setFilterBarCollapsed(false);
      setEditingFilterId(null);
      setPendingNewRowId(null);
      setPinnedRowIds(new Set());
    }
  }

  const edit = data.status === 'ready' && !readOnly ? data.edit : null;
  const canPersistViewId = Boolean(
    data.status === 'ready' &&
    edit &&
    !readOnly &&
    path &&
    !data.onSelectRouteView
  );
  const preferredViewId =
    data.status === 'ready'
      ? data.onSelectRouteView
        ? data.routeViewId
        : canPersistViewId
          ? (elementViewId ?? localViewId ?? null)
          : (localViewId ?? elementViewId ?? null)
      : null;
  const activeView: DatabaseView | null =
    data.status === 'ready'
      ? (data.database.views.find((view) => view.id === preferredViewId) ??
        data.database.views[0])
      : null;

  const selectView = (viewId: string) => {
    if (data.status !== 'ready') return;

    setPendingNewRowId(null);
    setPinnedRowIds(new Set());
    if (data.onSelectRouteView) {
      data.onSelectRouteView(viewId);
    } else if (canPersistViewId && path) {
      setLocalViewId(null);
      if (elementViewId !== viewId) {
        editor.update((tx) => {
          tx.history?.skip?.();
          nodesSet(tx, { viewId }, { at: path });
        });
      }
    } else {
      setLocalViewId(viewId);
    }
  };

  const effectiveView: DatabaseView | null = useMemo(() => {
    if (data.status !== 'ready' || !activeView) return null;
    if (edit) return activeView;

    const configOverride = localOverrides[activeView.id];
    const hasGroupOverride = Object.hasOwn(localGroupBy, activeView.id);

    if (!configOverride && !hasGroupOverride) return activeView;

    return {
      ...activeView,
      ...(configOverride ? { config: configOverride } : {}),
      ...(hasGroupOverride ? { groupBy: localGroupBy[activeView.id] } : {}),
    };
  }, [activeView, data.status, edit, localGroupBy, localOverrides]);

  const setGroupBy = (propertyId: string | null) => {
    if (data.status !== 'ready' || !effectiveView) return;
    if (edit) {
      edit.setView(effectiveView.id, { groupBy: propertyId });
      return;
    }
    setLocalGroupBy((current) => ({
      ...current,
      [effectiveView.id]: propertyId,
    }));
  };

  const patchViewConfig = (patch: ViewConfigPatch) => {
    if (data.status !== 'ready' || !effectiveView) return;
    if (
      (patch.sorts && patch.sorts.length > 0) ||
      (patch.filters && patch.filters.length > 0)
    ) {
      setFilterBarCollapsed(false);
    }
    if (
      patch.filters !== undefined ||
      patch.filterMode !== undefined ||
      patch.sorts !== undefined
    ) {
      setPinnedRowIds(new Set());
    }
    if (edit) {
      edit.setView(effectiveView.id, { configPatch: patch });
      return;
    }
    setLocalOverrides((current) => ({
      ...current,
      [effectiveView.id]: mergeLocalViewConfig(
        current[effectiveView.id] ?? effectiveView.config,
        patch
      ),
    }));
  };

  const pinRows = (rowIds: readonly string[]) => {
    if (rowIds.length === 0) return;
    setPinnedRowIds((current) => {
      const next = new Set(current);
      for (const id of rowIds) next.add(id);
      return next;
    });
  };

  const clearQuery = () => {
    setSearchQuery('');
    setPinnedRowIds(new Set());
    if (effectiveView && effectiveView.config.filters.length > 0) {
      patchViewConfig({ filters: [] });
    }
  };

  const readyDatabase = data.status === 'ready' ? data.database : null;
  const viewRows = useMemo<readonly DatabaseRow[]>(() => {
    if (!readyDatabase || !effectiveView) return [];
    const needle = searchQuery.trim().toLowerCase();
    const filtered = needle
      ? readyDatabase.rows.filter(
          (row) => pinnedRowIds.has(row.id) || rowMatchesSearch(row, needle)
        )
      : [...readyDatabase.rows];
    if (effectiveView.config.sorts.length === 0) return filtered;
    const { sorts } = effectiveView.config;
    return [...filtered].sort((a, b) => {
      for (const sort of sorts) {
        const av =
          sort.propertyId === 'title'
            ? (a.title ?? '')
            : (a.cells[sort.propertyId] ?? '');
        const bv =
          sort.propertyId === 'title'
            ? (b.title ?? '')
            : (b.cells[sort.propertyId] ?? '');
        const cmp = String(av).localeCompare(String(bv));
        if (cmp !== 0) return sort.direction === 'asc' ? cmp : -cmp;
      }
      return 0;
    });
  }, [effectiveView, pinnedRowIds, readyDatabase, searchQuery]);

  const hasActiveQuery = Boolean(
    effectiveView &&
    (effectiveView.config.filters.length > 0 || searchQuery.trim().length > 0)
  );

  const groupBy: BoardProperty | null =
    data.status === 'ready' && effectiveView?.layout === 'board'
      ? resolveBoardProperty(data.database.properties, effectiveView)
      : null;

  const activeGroupBy: GroupableProperty | null =
    data.status === 'ready' &&
    effectiveView &&
    GROUPABLE_LAYOUTS.has(effectiveView.layout)
      ? effectiveView.layout === 'board'
        ? groupBy
        : resolveGroupableProperty(data.database.properties, effectiveView)
      : null;

  const addFilterForProperty = (property: DatabaseProperties[number]) => {
    if (!effectiveView) return;
    if (effectiveView.config.filters.length >= MAX_FILTERS) {
      setFilterBarCollapsed(false);
      return;
    }
    const nextRule = defaultFilterRuleForProperty(property);
    patchViewConfig({
      filters: [...effectiveView.config.filters, nextRule],
    });
    setFilterBarCollapsed(false);
    setEditingFilterId(nextRule.id);
  };

  const sortByProperty = (propertyId: string, direction: 'asc' | 'desc') => {
    if (!effectiveView) return;
    const current = effectiveView.config.sorts;
    const existingIndex = current.findIndex(
      (sort) => sort.propertyId === propertyId
    );
    let nextSorts: typeof current;
    if (existingIndex !== -1) {
      nextSorts = current.map((sort, index) =>
        index === existingIndex ? { ...sort, direction } : sort
      );
    } else if (current.length < MAX_SORTS) {
      nextSorts = [...current, { direction, propertyId }];
    } else {
      nextSorts = [{ direction, propertyId }, ...current.slice(1)];
    }
    setFilterBarCollapsed(false);
    patchViewConfig({ sorts: nextSorts });
  };

  const addNewRow = (options?: {
    afterRowId?: string;
    cells?: Record<string, Cell | null>;
    templateId?: string;
    title?: string | null;
  }) => {
    if (data.status !== 'ready' || !edit || !effectiveView) return;

    const mergedCells: Record<string, Cell | null> = {};
    if (effectiveView.layout === 'board' && groupBy && groupBy.options[0]) {
      mergedCells[groupBy.id] = [groupBy.options[0].id];
    }
    if (options?.cells) {
      for (const [key, value] of Object.entries(options.cells)) {
        mergedCells[key] = value;
      }
    }

    const templateId =
      options?.templateId ??
      data.database.templates?.find((tpl) => tpl.isDefault)?.id;

    if (templateId && edit.createRowFromTemplate) {
      void edit
        .createRowFromTemplate(templateId, {
          cells: mergedCells,
          ...(options?.title !== undefined ? { title: options.title } : {}),
        })
        .then((createdId) => {
          if (createdId) {
            if (options?.afterRowId) {
              edit.reorderRows(createdId, options.afterRowId);
            }
            pinRows([createdId]);
            setPendingNewRowId(createdId);
          }
        });
      return;
    }

    const rowId = createLocalKey();
    const addedRow: DatabaseRowValues = {
      cells: mergedCells,
      rowId,
      ...(options?.title !== undefined ? { title: options.title } : {}),
    };

    const wrote =
      options?.afterRowId && edit.writeAndReorder
        ? edit.writeAndReorder(
            [],
            { afterRowId: options.afterRowId, rowId },
            { added: [addedRow] }
          )
        : edit.write([], { added: [addedRow] });

    if (wrote) {
      if (options?.afterRowId && !edit.writeAndReorder) {
        edit.reorderRows(rowId, options.afterRowId);
      }
      pinRows([rowId]);
      setPendingNewRowId(rowId);
    }
  };

  const handleSearchChange = (next: string) => {
    setPinnedRowIds(new Set());
    setSearchQuery(next);
  };

  return {
    activeGroupBy,
    activeView,
    addFilterForProperty,
    addNewRow,
    clearQuery,
    edit,
    editingFilterId,
    effectiveView,
    filterBarCollapsed,
    groupBy,
    handleSearchChange,
    hasActiveQuery,
    patchViewConfig,
    pendingNewRowId,
    pinRows,
    pinnedRowIds,
    searchQuery,
    selectView,
    setEditingFilterId,
    setFilterBarCollapsed,
    setGroupBy,
    setPendingNewRowId,
    setSearchQuery,
    sortByProperty,
    viewRows,
  };
}

/** Structural contract compatible with `MemoryDatabaseStore` from `platejs/database`. */
export type MemoryDatabaseStoreLike = {
  archiveRows: (databaseId: string, rowIds: readonly string[]) => boolean;
  changeSchema: (databaseId: string, change: SchemaChange) => boolean;
  classifyError?: (error: unknown) => DatabaseHistoryError;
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
  reorderRows: (
    databaseId: string,
    rowId: string,
    afterRowId: string | null
  ) => void;
  reorderViews: (databaseId: string, viewIds: readonly string[]) => void;
  replay?: (request: DatabaseReplayRequest) => void;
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
    rows: DatabaseRowValues[],
    additions?: DatabaseAdditions,
    reorder?: { afterRowId: string | null; rowId: string }
  ) => unknown;
};

/** Optional callbacks for `useMemoryDatabase` and `createMemoryDatabaseHook`. */
export type UseMemoryDatabaseOptions = {
  notify?: (message: string) => void;
  openPage?: (pageId: string) => void;
};

const noop = () => {};

type MemoryDatabaseHistoryBinding = {
  count: number;
  notify: (message: string) => void;
  unregister: () => void;
};

type DatabaseEditor = NonNullable<ReturnType<typeof useOptionalEditor>>;

const MEMORY_DATABASE_HISTORY_BINDINGS = new WeakMap<
  DatabaseEditor,
  WeakMap<MemoryDatabaseStoreLike, MemoryDatabaseHistoryBinding>
>();

function buildMemoryReplayRequest(
  step: DatabaseWriteStep
): DatabaseReplayRequest {
  const undo = step.target === 'before';
  const before = step.before ?? [];
  const [rows, expect] = undo ? [before, step.after] : [step.after, before];
  const req: DatabaseReplayRequest = { databaseId: step.databaseId };
  if (rows.length) req.rows = rows;
  if (expect.length) req.expect = expect;
  if (step.added.length) {
    req.replayTag = `${DATABASE_REPLAY_TAG_PREFIX}${step.writeId}`;
    req[undo ? 'trash' : 'restore'] = step.added;
  }
  if (
    step.reorder &&
    !(undo && step.added.some((row) => row.rowId === step.reorder?.rowId))
  ) {
    req.reorder = {
      afterRowId: undo
        ? step.reorder.beforeAfterRowId
        : step.reorder.afterRowId,
      rowId: step.reorder.rowId,
    };
  }
  return req;
}

function acquireMemoryDatabaseHistory(
  editor: DatabaseEditor,
  store: MemoryDatabaseStoreLike,
  notify: (message: string) => void
): () => void {
  if (typeof store.replay !== 'function') return noop;
  let byStore = MEMORY_DATABASE_HISTORY_BINDINGS.get(editor);
  if (!byStore) {
    byStore = new WeakMap();
    MEMORY_DATABASE_HISTORY_BINDINGS.set(editor, byStore);
  }
  let binding = byStore.get(store);
  if (!binding) {
    const entry: MemoryDatabaseHistoryBinding = {
      count: 0,
      notify,
      unregister: noop,
    };
    entry.unregister = historyRegister(editor, databaseWriteEffect, {
      replay: (step) => {
        try {
          store.replay?.(buildMemoryReplayRequest(step));
          return { status: 'applied', value: step };
        } catch (error) {
          const reason =
            error instanceof Error
              ? error.message
              : 'Could not save the database.';
          entry.notify(
            `Skipped a change that can no longer be ${step.target === 'before' ? 'undone' : 'redone'}: ${reason}`
          );
          return { reason, status: 'skipped' };
        }
      },
    });
    binding = entry;
    byStore.set(store, binding);
  }
  binding.count += 1;
  binding.notify = notify;
  const activeBinding = binding;
  const activeMap = byStore;
  return () => {
    activeBinding.count -= 1;
    if (activeBinding.count <= 0) {
      activeBinding.unregister();
      if (activeMap.get(store) === activeBinding) {
        activeMap.delete(store);
      }
    }
  };
}

function readOldValues(result: unknown): DatabaseRowValues[] | null {
  if (
    typeof result === 'object' &&
    result !== null &&
    'old' in result &&
    Array.isArray((result as { old?: unknown }).old)
  ) {
    return (result as { old: DatabaseRowValues[] }).old;
  }
  return null;
}

/** SSR-safe React hook binding a `MemoryDatabaseStore` to `DatabasePlugin`. */
export function useMemoryDatabase(
  store: MemoryDatabaseStoreLike,
  databaseId: string,
  options?: UseMemoryDatabaseOptions
): DatabaseData {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const notify = options?.notify ?? noop;
  const openPage = options?.openPage ?? noop;
  const notifyRef = useRef(notify);

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  useEffect(() => {
    if (!editor || readOnly || typeof store.replay !== 'function') {
      return undefined;
    }
    return acquireMemoryDatabaseHistory(editor, store, (message) =>
      notifyRef.current(message)
    );
  }, [editor, readOnly, store]);

  const snapshot = useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot(databaseId),
    () => store.getSnapshot(databaseId)
  );

  const edit = useMemo<DatabaseEdit>(() => {
    const performWrite = (
      rows: DatabaseRowValues[],
      additions?: DatabaseAdditions,
      reorderInput?: { afterRowId: string | null; rowId: string }
    ): boolean => {
      const added = additions?.added ?? [];
      if (rows.length + added.length === 0) return false;
      let beforeAfterRowId: string | null = null;
      if (reorderInput) {
        const current = store.getSnapshot(databaseId);
        const idx =
          current?.rows.findIndex((row) => row.id === reorderInput.rowId) ?? -1;
        beforeAfterRowId =
          idx > 0 ? (current?.rows[idx - 1]?.id ?? null) : null;
      }
      try {
        const result = store.write(databaseId, rows, additions, reorderInput);
        const old = readOldValues(result);
        if (editor && old !== null && typeof store.replay === 'function') {
          const step: DatabaseWriteStep = {
            added: added.map((row) => ({ ...row })),
            after: rows.map((row) => ({ ...row })),
            before: old,
            databaseId,
            ...(reorderInput
              ? {
                  reorder: {
                    afterRowId: reorderInput.afterRowId,
                    beforeAfterRowId,
                    rowId: reorderInput.rowId,
                  },
                }
              : {}),
            target: 'after',
            writeId: createLocalKey(),
          };
          historyRecord(editor, databaseWriteEffect, step);
        }
        return true;
      } catch (error) {
        if (error instanceof Error) notify(error.message);
        return false;
      }
    };

    return {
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
      write: (rows, additions) => performWrite(rows, additions),
      writeAndReorder: (rows, reorderInput, additions) =>
        performWrite(rows, additions, reorderInput),
    };
  }, [databaseId, editor, notify, store]);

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
 */
export function createMemoryDatabaseHook(
  store: MemoryDatabaseStoreLike,
  options?: UseMemoryDatabaseOptions
): (databaseId: string) => DatabaseData {
  function useBoundMemoryDatabase(databaseId: string) {
    return useMemoryDatabase(store, databaseId, options);
  }
  return Object.assign(useBoundMemoryDatabase, {
    [memorySnapshot]: store.getSnapshot,
  });
}
