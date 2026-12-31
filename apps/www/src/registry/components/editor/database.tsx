'use client';

import { ArrowUpRightIcon, DatabaseIcon, SearchIcon } from 'lucide-react';
import {
  blockOf,
  definePlugin,
  type Editor,
  elementOf,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  type NodeKey,
  pluginStoreFacet,
  point,
  provide,
  select,
  setProps,
  span,
} from 'platejs';
import {
  applyViewPatch,
  boardProperty,
  createDatabaseKey,
  type DatabaseElementNode,
  databaseId,
  databaseInsert,
  type DatabaseModel,
  DatabasePlugin,
  type DatabaseProperty,
  type DatabaseSummary,
  type DatabaseView,
  type DatabaseViewPatch,
  defaultRowValuesForFilters,
  emptyViewConfig,
  FILTER_OPERATORS_BY_TYPE,
  type FilterRule,
  type GridCell,
  groupProperty,
  insertOp,
  isSelectProperty,
  MAX_FILTERS,
  MAX_SORTS,
  positionAtEnd,
  type RecordOp,
  type RecordSource,
  type RowId,
  rowId,
  type SortDirection,
  viewSpecFromConfig,
  type ViewConfigPatch,
} from 'platejs/database';
import {
  useDatabaseHost,
  useDatabaseMetadata,
  useDatabaseSource,
  useDatabaseView,
} from 'platejs/database/react';
import { focusEditor, isComposingKeyEvent, resolveDOMNode } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  slotView,
  useEditor,
  useEditorReadOnly,
  useForeignSurface,
  useNodeKey,
  usePluginStore,
  useViewStore,
} from 'platejs/react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';

import { DatabaseBoard } from './database-board';
import { DatabaseCalendar } from './database-calendar';
import { isTyping, type TableEdit } from './database-cell';
import { DatabaseChart } from './database-chart';
import { DatabaseGallery } from './database-gallery';
import { DatabaseList } from './database-list';
import { DatabaseTable } from './database-table';
import { DatabaseTimeline } from './database-timeline';
import {
  DatabaseFilterBar,
  DatabaseQueryToolbar,
  DatabaseViewTabs,
  LAYOUTS,
} from './database-toolbar';
import {
  type AddRowOptions,
  type LayoutProps,
  MOBILE_BLEED_CLASS,
  placeAfter,
  type TableModel,
  useSaving,
  useTableEdit,
} from './database-views';

const TABBABLE =
  'a[href], button:not(:disabled), input:not(:disabled), [tabindex="0"]';

function tabStops(boundary: HTMLElement) {
  const table = boundary.querySelector('table');
  const stops = [...boundary.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) =>
      !table?.contains(element) || element.hasAttribute('data-column')
  );
  const add = table?.querySelector<HTMLElement>('[data-database-add]');
  const cell = stops.findIndex((element) =>
    element.hasAttribute('data-column')
  );

  if (add && cell !== -1) stops.splice(cell + 1, 0, add);

  return stops;
}

function enterDatabase(boundary: HTMLElement) {
  (
    boundary.querySelector<HTMLElement>('[data-column][tabindex="0"]') ??
    tabStops(boundary)[0]
  )?.focus();
}

const stopClipboard = (event: React.ClipboardEvent) => {
  event.stopPropagation();
  if (!isTyping(event.target)) event.preventDefault();
};

function LinkedSourcePicker({
  databases,
  onPick,
}: {
  databases: readonly DatabaseSummary[];
  onPick: (database: DatabaseSummary) => void;
}) {
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const matches = databases.filter((database) =>
    (database.title || 'Untitled database').toLowerCase().includes(search)
  );

  return (
    <div data-database-source-picker="">
      <p className="flex items-center gap-1.5 px-1.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
        <ArrowUpRightIcon className="size-3.5" />
        Select a data source
      </p>
      <div className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          aria-label="Search databases"
          className="h-12 w-full min-w-0 bg-transparent text-sm outline-none select-text placeholder:text-muted-foreground md:h-8 pointer-coarse:h-12 pointer-coarse:text-base"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && matches[0]) {
              event.preventDefault();
              onPick(matches[0]);
            }
          }}
          placeholder="Search databases…"
          value={query}
        />
      </div>
      <div className="mt-1 max-h-64 overflow-y-auto">
        {matches.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">
            {databases.length === 0
              ? 'No databases in this workspace yet.'
              : 'No matching databases.'}
          </p>
        ) : (
          matches.map((database) => (
            <button
              className="flex min-h-12 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12"
              key={database.id}
              onClick={() => onPick(database)}
              type="button"
            >
              <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                {database.icon ?? <DatabaseIcon className="size-4" />}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {database.title || 'Untitled database'}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {database.views.length}{' '}
                {database.views.length === 1 ? 'view' : 'views'}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** Holds the block that a linked view goes to while a person picks its table. */
const DatabaseLinkPlugin = definePlugin({
  key: 'databaseLink',
  build: () => [
    provide(pluginStoreFacet, {
      initialViewState: (): { anchor: NodeKey | null } => ({ anchor: null }),
      key: 'databaseLink',
    }),
    slotView('afterEditable', DatabaseLinkPicker),
  ],
});

/** Asks which table a linked view shows. The document only changes once somebody picks one. */
export function linkDatabase(editor: Editor) {
  if (editor.readOnly || !hasPlugin(editor, DatabaseLinkPlugin)) return;

  getPluginViewStore(editor, DatabaseLinkPlugin).set({
    anchor: blockOf(editor)?.key ?? null,
  });
}

const NO_DATABASES: readonly DatabaseSummary[] = [];

function DatabaseLinkPicker() {
  const editor = useEditor();
  const anchor = useViewStore(DatabaseLinkPlugin, 'anchor');
  const host = useDatabaseHost();
  const subscribe = useCallback(
    (listener: () => void) => host?.subscribe?.(listener) ?? (() => {}),
    [host]
  );
  const read = () => host?.databases?.() ?? NO_DATABASES;
  const databases = useSyncExternalStore(subscribe, read, read);
  const virtualAnchor = useMemo(
    () =>
      anchor && {
        getBoundingClientRect: () =>
          resolveDOMNode(editor, anchor)?.getBoundingClientRect() ??
          new DOMRect(),
      },
    [anchor, editor]
  );

  if (!virtualAnchor) return null;

  const close = () =>
    getPluginViewStore(editor, DatabaseLinkPlugin).set({ anchor: null });

  return (
    <FloatingPopover
      onOpenChange={(open) => {
        if (!open) close();
      }}
      open
    >
      <FloatingPopoverAnchor element={virtualAnchor} />
      <FloatingPopoverContent
        align="start"
        aria-label="Link a database"
        className="w-md max-w-[calc(100vw-1rem)] p-1.5 text-sm"
        sideOffset={4}
      >
        <LinkedSourcePicker
          databases={databases}
          onPick={(database) => {
            close();
            databaseInsert(editor, {
              databaseId: database.id,
              viewId: database.views[0]?.id,
            });
            focusEditor(editor);
          }}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

type LocalView = Partial<Pick<DatabaseView, 'config' | 'groupBy'>>;

/** The page that shows a table keeps the open view in its address. */
export type DatabasePage = {
  viewId: string | null;
  onSelectView: (viewId: string) => void;
};

/**
 * What a person sees of a table: the open view with its query, and the rows that they just added. A reader changes the
 * view for themselves only.
 */
function useViewSession({
  database,
  edit,
  elementViewId,
  page,
}: {
  database: TableModel;
  edit: TableEdit | null;
  elementViewId?: string;
  page?: DatabasePage;
}) {
  const editor = useEditor();
  const nodeKey = useNodeKey();
  const { properties, source, views } = database;
  const [localViewId, setLocalViewId] = useState<string | null>(null);
  const [localViews, setLocalViews] = useState<
    Readonly<Record<string, LocalView>>
  >({});
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBarCollapsed, setFilterBarCollapsed] = useState(false);
  const [editingFilterId, setEditingFilterId] = useState<string | null>(null);
  const [pendingNewRowId, setPendingNewRowId] = useState<RowId | null>(null);
  const [pinned, setPinned] = useState<ReadonlySet<RowId>>(() => new Set());

  const viewId = page
    ? page.viewId
    : edit
      ? (elementViewId ?? localViewId)
      : (localViewId ?? elementViewId);
  const saved = views.find((each) => each.id === viewId) ?? views[0];
  const view: DatabaseView = edit
    ? saved
    : { ...saved, ...localViews[saved.id] };
  const { filterMode, filters, sorts } = view.config;

  // The layouts group the rows and calculate the columns themselves, so the live view only filters and sorts.
  const spec = useMemo(
    () =>
      viewSpecFromConfig(
        {
          config: { ...emptyViewConfig(), filterMode, filters, sorts },
          groupBy: null,
          layout: 'table',
        },
        properties,
        { pinned, search: searchQuery }
      ),
    [filterMode, filters, pinned, properties, searchQuery, sorts]
  );
  const snapshot = useDatabaseView(source, spec);
  const rows = useMemo(() => {
    const byId = source.rows();

    return snapshot?.ids().flatMap((id) => byId?.get(id) ?? []) ?? [];
  }, [snapshot, source]);

  const selectView = (next: string) => {
    setPendingNewRowId(null);
    setPinned(new Set());
    if (page) {
      page.onSelectView(next);
    } else if (edit) {
      setLocalViewId(null);
      if (elementViewId !== next) {
        editor.update((tx) => setProps(tx, nodeKey, { viewId: next }), {
          save: false,
        });
      }
    } else {
      setLocalViewId(next);
    }
  };

  const changeView = (
    patch: Pick<DatabaseViewPatch, 'configPatch' | 'groupBy'>
  ) => {
    if (edit) {
      edit.setView(view.id, patch);

      return;
    }
    setLocalViews((current) => {
      const local = current[saved.id];
      const { config, groupBy } = applyViewPatch({ ...saved, ...local }, patch);

      return {
        ...current,
        [saved.id]: {
          ...local,
          ...(patch.configPatch && { config }),
          ...(patch.groupBy !== undefined && { groupBy }),
        },
      };
    });
  };

  const patchViewConfig = (configPatch: ViewConfigPatch) => {
    if (configPatch.sorts?.length || configPatch.filters?.length) {
      setFilterBarCollapsed(false);
    }
    if (configPatch.filters || configPatch.filterMode || configPatch.sorts) {
      setPinned(new Set());
    }
    changeView({ configPatch });
  };

  const pinRows = (rowIds: readonly RowId[]) => {
    if (rowIds.length === 0) return;
    setPinned((current) => new Set([...current, ...rowIds]));
  };

  const board = boardProperty(properties, view);

  return {
    board,
    editingFilterId,
    filterBarCollapsed,
    groupBy: groupProperty(properties, view),
    hasActiveQuery: filters.length > 0 || searchQuery.trim().length > 0,
    patchViewConfig,
    pendingNewRowId,
    pinRows,
    rows,
    searchQuery,
    selectView,
    setEditingFilterId,
    setFilterBarCollapsed,
    view,
    addFilter: (property: DatabaseProperty) => {
      setFilterBarCollapsed(false);
      if (filters.length >= MAX_FILTERS) return;

      const [op] = FILTER_OPERATORS_BY_TYPE[property.type];
      const rule: FilterRule = {
        id: createDatabaseKey(),
        op,
        propertyId: property.id,
        value: isSelectProperty(property)
          ? (property.options[0]?.id ?? '')
          : '',
      };

      patchViewConfig({ filters: [...filters, rule] });
      setEditingFilterId(rule.id);
    },
    addRow: ({ afterRowId, ...given }: AddRowOptions = {}) => {
      const id = rowId(createDatabaseKey());

      if (!edit || !id) return;

      const template = database.templates?.find((each) =>
        given.templateId ? each.id === given.templateId : each.isDefault
      );
      const defaults = defaultRowValuesForFilters(properties, view);
      const column = view.layout === 'board' ? board?.options[0] : undefined;
      const { pos, shifts } = afterRowId
        ? placeAfter(edit.rows(), afterRowId)
        : { pos: positionAtEnd(edit.rows()), shifts: [] };
      const values = {
        cells: {
          ...(board && column && { [board.id]: [column.id] }),
          ...template?.cells,
          ...defaults.cells,
          ...given.cells,
        },
        title:
          given.title === undefined
            ? (defaults.title ?? template?.name)
            : given.title,
      };
      const ops: RecordOp[] = [
        insertOp(id, pos, values, source.hasPages),
        ...shifts,
      ];

      if (template?.icon && source.hasPages) {
        ops.push({ icon: template.icon, kind: 'page', row: id });
      }
      if (edit.write(ops)) {
        pinRows([id]);
        setPendingNewRowId(id);
      }
    },
    clearQuery: () => {
      setSearchQuery('');
      setPinned(new Set());
      if (filters.length > 0) patchViewConfig({ filters: [] });
    },
    search: (next: string) => {
      setPinned(new Set());
      setSearchQuery(next);
    },
    setGroupBy: (groupBy: string | null) => changeView({ groupBy }),
    sortBy: (propertyId: string, direction: SortDirection) => {
      const sort = { direction, propertyId };
      const isSorted = sorts.some((each) => each.propertyId === propertyId);

      patchViewConfig({
        sorts: isSorted
          ? sorts.map((each) => (each.propertyId === propertyId ? sort : each))
          : sorts.length < MAX_SORTS
            ? [...sorts, sort]
            : [sort, ...sorts.slice(1)],
      });
    },
  };
}

function DatabaseContent({
  autoUpdating,
  edit,
  elementViewId,
  isLinked,
  model,
  openPage,
  page,
  saving,
  source,
}: {
  edit: TableEdit | null;
  isLinked: boolean;
  model: DatabaseModel;
  openPage: (pageId: string) => void;
  saving: boolean;
  source: RecordSource;
  autoUpdating?: Readonly<Record<string, readonly string[]>>;
  elementViewId?: string;
  page?: DatabasePage;
}) {
  const database = useMemo(() => ({ ...model, source }), [model, source]);
  const session = useViewSession({ database, edit, elementViewId, page });
  const { board, patchViewConfig, view } = session;
  const { config, layout } = view;
  const [toolbarOpen, setToolbarOpen] = useState(false);
  const [memory] = useState(() => {
    let cell: GridCell | null = null;

    return {
      read: () => cell,
      write: (next: GridCell) => {
        cell = next;
      },
    };
  });
  const filterBarVisible =
    config.filters.length + config.sorts.length > 0 &&
    !session.filterBarCollapsed;
  const isQuietInline =
    !page &&
    database.views.length === 1 &&
    !session.hasActiveQuery &&
    config.sorts.length === 0 &&
    config.hiddenProperties.length === 0 &&
    !toolbarOpen;
  const layoutProps = {
    database,
    edit,
    groupBy: session.groupBy,
    hasActiveQuery: session.hasActiveQuery,
    onAddRow: edit ? session.addRow : undefined,
    onClearQuery: session.clearQuery,
    onPinRows: session.pinRows,
    openPage,
    pendingNewRowId: session.pendingNewRowId,
    rows: session.rows,
    view,
  } satisfies LayoutProps;

  const renderLayout = () => {
    switch (layout) {
      case 'board': {
        return board ? (
          <DatabaseBoard
            {...layoutProps}
            groupBy={board}
            key={`${view.id}:${board.id}`}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground">
            <span>Add a select or status property to use Board view.</span>
            {edit && (
              <button
                className="min-h-12 rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
                onClick={() => edit.setView(view.id, { layout: 'table' })}
                type="button"
              >
                Switch to {LAYOUTS.table.label}
              </button>
            )}
          </div>
        );
      }
      case 'calendar': {
        return (
          <DatabaseCalendar
            {...layoutProps}
            key={view.id}
            onPatchConfig={patchViewConfig}
          />
        );
      }
      case 'chart': {
        return (
          <DatabaseChart
            {...layoutProps}
            key={view.id}
            onPatchConfig={patchViewConfig}
          />
        );
      }
      case 'gallery': {
        return <DatabaseGallery {...layoutProps} key={view.id} />;
      }
      case 'list': {
        return <DatabaseList {...layoutProps} key={view.id} />;
      }
      case 'timeline': {
        return (
          <DatabaseTimeline
            {...layoutProps}
            key={view.id}
            onPatchConfig={patchViewConfig}
          />
        );
      }
      default: {
        return (
          <DatabaseTable
            {...layoutProps}
            autoUpdating={autoUpdating}
            memory={memory}
            onFilterProperty={session.addFilter}
            onPatchConfig={patchViewConfig}
            onSortProperty={session.sortBy}
          />
        );
      }
    }
  };

  return (
    <>
      {!page && (
        <div className="flex min-w-0 items-center gap-1.5 md:mb-1 pointer-coarse:mb-0">
          <button
            className="-mx-1 inline-flex min-h-12 min-w-12 touch-manipulation items-center rounded px-1 text-left text-base font-semibold no-underline transition-colors hover:bg-accent md:min-h-0 md:min-w-0 pointer-coarse:min-h-12 pointer-coarse:min-w-12"
            onClick={() => openPage(source.id)}
            type="button"
          >
            {database.icon && (
              <span className="mr-1 shrink-0">{database.icon}</span>
            )}
            <span className="truncate">{database.title || 'New database'}</span>
          </button>
          {isLinked && (
            <span
              aria-label="Linked view"
              className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-xs text-muted-foreground"
              title="Linked view of a database"
            >
              <ArrowUpRightIcon className="size-3.5" />
              <span className="max-sm:sr-only">Linked</span>
            </span>
          )}
          {saving && (
            <span className="text-xs text-muted-foreground">Saving…</span>
          )}
        </div>
      )}
      <div
        className={cn(
          'mb-1.5 flex flex-wrap items-center justify-between gap-2 pb-1.5 max-sm:flex-col max-sm:items-stretch',
          layout !== 'table' && 'border-b border-border',
          MOBILE_BLEED_CLASS
        )}
      >
        <DatabaseViewTabs
          activeView={view}
          database={database}
          edit={edit}
          onSelectView={session.selectView}
          saving={!!page && saving}
        />
        <DatabaseQueryToolbar
          canEditProperties={edit !== null && layout !== 'chart'}
          className={
            isQuietInline
              ? 'opacity-0 transition-opacity group-hover/database:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100'
              : undefined
          }
          edit={edit}
          filterBarOpen={filterBarVisible}
          groupBy={session.groupBy?.id ?? null}
          onAddFilter={session.addFilter}
          onAddRow={edit ? session.addRow : undefined}
          onGroupByChange={session.setGroupBy}
          onPatchConfig={patchViewConfig}
          onPopoverOpenChange={setToolbarOpen}
          onSearchChange={session.search}
          onToggleFilterBar={() =>
            session.setFilterBarCollapsed((collapsed) => !collapsed)
          }
          properties={database.properties}
          searchQuery={session.searchQuery}
          templates={database.templates}
          view={view}
        />
      </div>
      <DatabaseFilterBar
        collapsed={session.filterBarCollapsed}
        editingFilterId={session.editingFilterId}
        onAddFilter={session.addFilter}
        onEditingFilterChange={session.setEditingFilterId}
        onPatchConfig={patchViewConfig}
        properties={database.properties}
        view={view}
      />
      {renderLayout()}
    </>
  );
}

const MESSAGES = {
  error: 'Could not load this database.',
  loading: 'Loading…',
  missing: 'This database is not available.',
  ready: 'Loading…',
  revoked: 'You no longer have access to this database.',
};

const canReload = (
  source: RecordSource | null
): source is RecordSource & { reload: () => Promise<void> } =>
  !!source && 'reload' in source && typeof source.reload === 'function';

export type DatabaseElementProps = EditorElementProps<DatabaseElementNode> & {
  /** Rows that an AI column is filling in, by property. */
  autoUpdating?: Readonly<Record<string, readonly string[]>>;
  /** Marks a view of a table that lives on another page. */
  isLinked?: boolean;
  /** Set on the page of the table itself. */
  page?: DatabasePage;
};

export function DatabaseElement({
  autoUpdating,
  isLinked = false,
  page,
  ...props
}: DatabaseElementProps) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const nodeKey = useNodeKey();
  const host = useDatabaseHost();
  const source = useDatabaseSource(element.databaseId);
  const { meta, status } = useDatabaseMetadata(source);
  const [saving, track] = useSaving();
  const edit = useTableEdit(source, track);
  const boundary = useRef<HTMLDivElement>(null);
  const entering = usePluginStore(DatabasePlugin, 'entering') === nodeKey;
  const model =
    status === 'ready' || status === 'error' ? (meta?.model ?? null) : null;

  useEffect(() => {
    if (!entering || !boundary.current) return;

    enterDatabase(boundary.current);
    getPluginStore(editor, DatabasePlugin).set({ entering: null });
  }, [editor, entering]);

  useEffect(() => {
    const node = boundary.current;

    if (!node) return undefined;

    const onBeforeInput = (event: InputEvent) => {
      event.stopPropagation();
      if (!isTyping(event.target)) event.preventDefault();
    };

    node.addEventListener('beforeinput', onBeforeInput);

    return () => node.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  const leave = (to: 'block' | 'next' | 'previous') => {
    if (to !== 'block' && boundary.current) {
      const stops = tabStops(boundary.current);
      const index = stops.findIndex((stop) =>
        stop.contains(document.activeElement)
      );
      const next = stops[index + (to === 'next' ? 1 : -1)];

      if (index !== -1 && next) {
        next.focus();

        return true;
      }
      if (to === 'previous' && page) {
        const titleInput = document.querySelector<HTMLElement>(
          '[data-document-title]'
        );

        if (titleInput) {
          titleInput.focus();

          return true;
        }
      }
    }
    if (readOnly) return false;

    const el = elementOf(editor, nodeKey);
    const pt = el ? point(el.at, el.root) : null;

    if (pt) {
      editor.update((tx) => {
        select(tx, span(pt.pos, pt.pos, pt.root));
      });
      focusEditor(editor);
    }

    return true;
  };

  // The first block of a table is its own one, and all after it are views of that.
  const isSecondaryEmbed = (() => {
    if (!source) return false;
    for (const [key] of editor.doc.nodes(span(0, editor.doc.size()))) {
      const candidate = elementOf(editor, key)?.node;
      if (
        candidate?.type === element.type &&
        candidate.databaseId === element.databaseId
      ) {
        return key !== nodeKey;
      }
    }
    return false;
  })();

  const foreignSurface = useForeignSurface({
    exitOnEscape: 'block',
    onExit: (direction) => {
      if (readOnly) return true;
      return leave(
        direction === 'block'
          ? 'block'
          : direction === 'before'
            ? 'previous'
            : 'next'
      );
    },
    undo: edit ? 'host' : 'local',
  });

  return (
    <EditorElement {...props} className={page ? 'my-0' : 'my-2'}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard and clipboard boundary isolating database grid controls from the host editor. */}
      <div
        {...foreignSurface.surfaceProps}
        aria-label={model?.title || 'Database'}
        className="group/database cursor-default select-none"
        data-database-boundary=""
        onCopy={stopClipboard}
        onCut={stopClipboard}
        onKeyDown={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;

          event.stopPropagation();

          const mod = event.metaKey || event.ctrlKey;

          if (
            event.defaultPrevented ||
            isComposingKeyEvent(event) ||
            isTyping(event.target) ||
            (event.target instanceof Element &&
              event.target.closest('[role="menu"]'))
          ) {
            return;
          }

          if (event.key === 'Tab' && !mod && !event.altKey) {
            if (leave(event.shiftKey ? 'previous' : 'next')) {
              event.preventDefault();
            }
          } else if (
            mod &&
            typeof event.key === 'string' &&
            event.key.toLowerCase() === 'a'
          ) {
            event.preventDefault();
          }

          foreignSurface.surfaceProps.onKeyDown(event);
        }}
        onMouseDown={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;

          event.stopPropagation();
        }}
        onPaste={stopClipboard}
        ref={(node) => {
          boundary.current = node;
          foreignSurface.attach(node);
        }}
        role="region"
      >
        {source && model && (
          <DatabaseContent
            autoUpdating={autoUpdating}
            edit={edit}
            elementViewId={element.viewId}
            isLinked={isLinked || isSecondaryEmbed}
            key={source.id}
            model={model}
            openPage={(pageId) => host?.openPage?.(pageId)}
            page={page}
            saving={saving}
            source={source}
          />
        )}
        {(!model || status === 'error') && (
          <p className="flex items-center gap-2 border-y border-border px-2 py-1.5 text-sm text-muted-foreground">
            {databaseId(element.databaseId) ? (
              MESSAGES[status]
            ) : (
              <>
                <ArrowUpRightIcon className="size-3.5" />
                Linked view without a data source.
              </>
            )}
            {status === 'error' && canReload(source) && (
              <button
                className="min-h-12 min-w-12 underline hover:text-foreground md:min-h-0 md:min-w-0 pointer-coarse:min-h-12 pointer-coarse:min-w-12"
                onClick={() => void source.reload()}
                type="button"
              >
                Retry
              </button>
            )}
          </p>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const DatabaseKit = [
  DatabasePlugin,
  nodeView({
    component: DatabaseElement,
    type: DatabasePlugin.key,
  }),
  DatabaseLinkPlugin,
];
