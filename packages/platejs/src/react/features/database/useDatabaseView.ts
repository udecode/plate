import { useState } from 'react';

import { AuthoredPlugin } from '../../../authored';
import {
  applyViewQuery,
  boardProperty,
  createDatabaseKey,
  type DatabaseData,
  type DatabaseProperties,
  type DatabaseView,
  defaultRowValuesForFilters,
  FILTER_OPERATORS_BY_TYPE,
  type FilterRule,
  MAX_FILTERS,
  MAX_SORTS,
  mergeViewConfig,
  type ViewConfig,
  type ViewConfigPatch,
} from '../../../features/database';
import { useEditor, useEditorReadOnly, usePath } from '../../core';

/** Create a default `FilterRule` with an appropriate starter operator for a database property. */
export function defaultFilterRuleForProperty(
  property: DatabaseProperties[number]
): FilterRule {
  const op = FILTER_OPERATORS_BY_TYPE[property.type][0];

  return {
    id: createDatabaseKey(),
    op,
    propertyId: property.id,
    value:
      property.type === 'select' || property.type === 'multi-select'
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
  const [localViewId, setLocalViewId] = useState<string | null>(null);
  const [localOverrides, setLocalOverrides] = useState<
    Record<string, ViewConfig>
  >({});
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBarCollapsed, setFilterBarCollapsed] = useState(false);
  const [editingFilterId, setEditingFilterId] = useState<string | null>(null);
  const [pendingNewRowId, setPendingNewRowId] = useState<string | null>(null);
  const [pinnedRowIds, setPinnedRowIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const edit = data.status === 'ready' && !readOnly ? data.edit : null;
  const authored = editor.plugin(AuthoredPlugin);
  const isSuggesting =
    authored.installed && authored.read.view().intent === 'propose';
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

  const effectiveView: DatabaseView | null =
    data.status === 'ready' && activeView
      ? !edit && localOverrides[activeView.id]
        ? { ...activeView, config: localOverrides[activeView.id] }
        : activeView
      : null;

  const patchViewConfig = (patch: ViewConfigPatch) => {
    if (data.status !== 'ready' || !effectiveView) return;

    if (
      (patch.sorts && patch.sorts.length > 0) ||
      (patch.filters && patch.filters.length > 0)
    ) {
      setFilterBarCollapsed(false);
    }
    setPinnedRowIds(new Set());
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

  const viewRows =
    data.status === 'ready' && effectiveView
      ? applyViewQuery(
          data.database.rows,
          data.database.properties,
          effectiveView,
          {
            pinnedRowIds,
            searchQuery,
          }
        )
      : [];

  const hasActiveQuery = Boolean(
    effectiveView &&
    (effectiveView.config.filters.length > 0 || searchQuery.trim().length > 0)
  );

  const groupBy =
    data.status === 'ready' && effectiveView?.layout === 'board'
      ? boardProperty(data.database.properties, effectiveView)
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

  const addNewRow = () => {
    if (data.status !== 'ready' || !edit || !effectiveView) return;

    const rowId = createDatabaseKey();
    const defaults = defaultRowValuesForFilters(
      data.database.properties,
      effectiveView
    );
    const cells = { ...defaults.cells };

    if (
      effectiveView.layout === 'board' &&
      groupBy &&
      cells[groupBy.id] === undefined &&
      groupBy.options[0]
    ) {
      cells[groupBy.id] = [groupBy.options[0].id];
    }

    if (
      edit.write([], {
        added: [
          {
            cells,
            rowId,
            ...(defaults.title !== undefined ? { title: defaults.title } : {}),
          },
        ],
      })
    ) {
      pinRows([rowId]);
      setPendingNewRowId(rowId);
    }
  };

  const handleSearchChange = (next: string) => {
    setPinnedRowIds(new Set());
    setSearchQuery(next);
  };

  return {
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
    setPendingNewRowId,
    setSearchQuery,
    sortByProperty,
    viewRows,
  };
}
