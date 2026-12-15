import { useMemo, useState } from 'react';

import {
  applyViewQuery,
  boardProperty,
  type Cell,
  createDatabaseKey,
  type DatabaseData,
  type DatabaseLayout,
  type DatabaseProperties,
  type DatabaseView,
  defaultRowValuesForFilters,
  FILTER_OPERATORS_BY_TYPE,
  type FilterRule,
  groupableProperty,
  MAX_FILTERS,
  MAX_SORTS,
  mergeViewConfig,
  type ViewConfig,
  type ViewConfigPatch,
} from '../../../features/database';
import { getOptionalAuthoredRead } from '../../../internal/authored/optionalAuthored.internal';
import { useEditor, useEditorReadOnly, usePath } from '../../core';

const GROUPABLE_LAYOUTS = new Set<DatabaseLayout>([
  'board',
  'gallery',
  'list',
  'table',
]);

function defaultFilterRuleForProperty(
  property: DatabaseProperties[number]
): FilterRule {
  const op = FILTER_OPERATORS_BY_TYPE[property.type][0];

  return {
    id: createDatabaseKey(),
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
  const authored = getOptionalAuthoredRead(editor);
  const isSuggesting = Boolean(
    authored && authored.view().intent === 'propose'
  );
  const canPersistViewId = Boolean(
    data.status === 'ready' &&
    edit &&
    !readOnly &&
    !isSuggesting &&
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
          tx.history.skip();
          tx.nodes.set({ viewId }, { at: path });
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
      [effectiveView.id]: mergeViewConfig(
        current[effectiveView.id] ?? effectiveView.config,
        patch,
        data.database.properties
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
  const viewRows = useMemo(
    () =>
      readyDatabase && effectiveView
        ? applyViewQuery(
            readyDatabase.rows,
            readyDatabase.properties,
            effectiveView,
            {
              pinnedRowIds,
              searchQuery,
            }
          )
        : [],
    [effectiveView, pinnedRowIds, readyDatabase, searchQuery]
  );

  const hasActiveQuery = Boolean(
    effectiveView &&
    (effectiveView.config.filters.length > 0 || searchQuery.trim().length > 0)
  );

  const groupBy =
    data.status === 'ready' && effectiveView?.layout === 'board'
      ? boardProperty(data.database.properties, effectiveView)
      : null;

  const activeGroupBy =
    data.status === 'ready' &&
    effectiveView &&
    GROUPABLE_LAYOUTS.has(effectiveView.layout)
      ? effectiveView.layout === 'board'
        ? groupBy
        : groupableProperty(data.database.properties, effectiveView)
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

    const defaults = defaultRowValuesForFilters(
      data.database.properties,
      effectiveView
    );
    const mergedCells: Record<string, Cell | null> = { ...defaults.cells };

    if (
      effectiveView.layout === 'board' &&
      groupBy &&
      mergedCells[groupBy.id] === undefined &&
      groupBy.options[0]
    ) {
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
          ...(options?.title !== undefined
            ? { title: options.title }
            : defaults.title !== undefined
              ? { title: defaults.title }
              : {}),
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

    const rowId = createDatabaseKey();
    const title = options?.title !== undefined ? options.title : defaults.title;
    const addedRow = {
      cells: mergedCells,
      rowId,
      ...(title !== undefined ? { title } : {}),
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
