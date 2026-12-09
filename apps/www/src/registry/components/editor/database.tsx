'use client';

import { ArrowUpRightIcon, DatabaseIcon, SearchIcon } from 'lucide-react';
import {
  boardProperty,
  type DatabaseSummary,
  type GridCell,
  groupableProperty,
  isDatabaseHistoryEntry,
} from 'platejs/database';
import { DatabasePlugin, useDatabaseView } from 'platejs/database/react';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
  useForeignSurface,
  usePath,
  usePluginStore,
} from 'platejs/react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { DatabaseBoard } from './database-board';
import { DatabaseCalendar } from './database-calendar';
import { DatabaseChart } from './database-chart';
import { DatabaseGallery } from './database-gallery';
import { DatabaseList } from './database-list';
import { DatabaseTable, isTyping } from './database-table';
import { DatabaseTimeline } from './database-timeline';
import {
  canGroupLayout,
  DatabaseFilterBar,
  DatabaseQueryToolbar,
  DatabaseViewTabs,
  LAYOUTS,
} from './database-toolbar';
import type { LayoutProps } from './database-views';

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
    <div
      className="w-full max-w-md rounded-lg border border-border bg-popover p-1.5 text-sm text-popover-foreground shadow-xs"
      data-database-source-picker=""
    >
      <p className="flex items-center gap-1.5 px-1.5 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
        <ArrowUpRightIcon className="size-3.5" />
        Select a data source
      </p>
      <div className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          aria-label="Search databases"
          autoFocus
          className="h-8 w-full min-w-0 bg-transparent text-sm outline-none select-text placeholder:text-muted-foreground pointer-coarse:text-base"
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
              className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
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

const MESSAGES = {
  error: 'Could not load this database.',
  loading: 'Loading…',
  missing: 'This database is not available.',
};

export function DatabaseElement(
  props: EditorElementProps<typeof DatabasePlugin>
) {
  const useDatabase = usePluginStore(DatabasePlugin, 'useDatabase');
  const data = useDatabase(props.element.databaseId);
  const useDatabaseList = usePluginStore(DatabasePlugin, 'useDatabaseList');
  const databases = useDatabaseList();
  const [localGroupBy, setLocalGroupBy] = useState<
    Readonly<Record<string, string | null>>
  >({});
  const readOnly = useEditorReadOnly();
  const editor = useEditor();
  const path = usePath();
  const boundary = useRef<HTMLDivElement>(null);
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
  const entering =
    usePluginStore(DatabasePlugin, 'entering') === editor.key(props.element);

  const {
    addFilterForProperty,
    addNewRow,
    clearQuery,
    edit,
    editingFilterId,
    effectiveView,
    filterBarCollapsed,
    handleSearchChange,
    hasActiveQuery,
    patchViewConfig,
    pendingNewRowId,
    pinRows,
    searchQuery,
    selectView,
    setEditingFilterId,
    setFilterBarCollapsed,
    sortByProperty,
    viewRows,
  } = useDatabaseView({
    data,
    elementViewId: props.element.viewId,
  });

  useEffect(() => {
    if (!entering || !boundary.current) return;

    enterDatabase(boundary.current);
    editor.plugin(DatabasePlugin).store.set({ entering: null });
  }, [editor, entering]);

  useEffect(() => {
    const element = boundary.current;

    if (!element) return undefined;

    const onBeforeInput = (event: InputEvent) => {
      event.stopPropagation();
      if (!isTyping(event.target)) event.preventDefault();
    };

    element.addEventListener('beforeinput', onBeforeInput);

    return () => element.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  const leave = (to: 'block' | 'next' | 'previous') => {
    const element = boundary.current;

    if (to !== 'block' && element) {
      const stops = tabStops(element);
      const index = stops.findIndex((stop) =>
        stop.contains(document.activeElement)
      );
      const next = stops[index + (to === 'next' ? 1 : -1)];

      if (index !== -1 && next) {
        next.focus();

        return true;
      }
      if (to === 'previous' && data.status === 'ready' && data.isPage) {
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

    const point = path && editor.read.points.start(path);

    if (point) {
      editor.update.selection.set({ anchor: point, focus: point });
      editor.api.dom.focus();
    }

    return true;
  };

  const isPage = data.status === 'ready' && Boolean(data.isPage);
  const isPendingLink = props.element.databaseId === '';
  const isSecondaryEmbed = (() => {
    if (isPendingLink || !path) return false;
    const first = editor.read.nodes
      .entries({
        match: (candidate) =>
          'type' in candidate &&
          candidate.type === props.element.type &&
          'databaseId' in candidate &&
          candidate.databaseId === props.element.databaseId,
        voids: true,
      })
      .next().value;

    return first ? first[0] !== props.element : false;
  })();
  const isLinked =
    data.status === 'ready' && Boolean(data.isLinked || isSecondaryEmbed);
  const groupView =
    effectiveView && Object.hasOwn(localGroupBy, effectiveView.id)
      ? { ...effectiveView, groupBy: localGroupBy[effectiveView.id] }
      : effectiveView;
  const boardGroup =
    data.status === 'ready' && groupView?.layout === 'board'
      ? boardProperty(data.database.properties, groupView)
      : null;
  const activeGroup =
    data.status === 'ready' && groupView && canGroupLayout(groupView.layout)
      ? groupView.layout === 'board'
        ? boardGroup
        : groupableProperty(data.database.properties, groupView)
      : null;
  const setGroupBy = (propertyId: string | null) => {
    if (!effectiveView) return;
    if (edit) {
      edit.setView(effectiveView.id, { groupBy: propertyId });

      return;
    }

    setLocalGroupBy((current) => ({
      ...current,
      [effectiveView.id]: propertyId,
    }));
  };
  const linkSource = (database: DatabaseSummary) => {
    if (!path) return;

    editor.update((tx) =>
      tx.nodes.set(
        { databaseId: database.id, viewId: database.views[0]?.id },
        { at: path }
      )
    );
  };
  const hasFilterOrSort =
    effectiveView !== null &&
    (effectiveView.config.filters.length > 0 ||
      effectiveView.config.sorts.length > 0);
  const filterBarVisible = hasFilterOrSort && !filterBarCollapsed;
  const isQuietInline =
    data.status === 'ready' &&
    effectiveView !== null &&
    !isPage &&
    data.database.views.length === 1 &&
    !hasActiveQuery &&
    effectiveView.config.sorts.length === 0 &&
    effectiveView.config.hiddenProperties.length === 0 &&
    !toolbarOpen;

  const foreignSurface = useForeignSurface({
    at: path,
    exitOnEscape: 'block',
    onExit: (direction) => {
      if (readOnly) return true;
      return leave(
        direction === 'block'
          ? 'block'
          : direction === 'backward'
            ? 'previous'
            : 'next'
      );
    },
    undo: {
      focusPolicy: 'preserve',
      mode: 'host',
      onBlocked: (direction, reason) => {
        if (reason === 'busy') {
          toast.error('Still saving the last change.');
        } else if (reason === 'outside-scope') {
          toast.error(
            direction === 'redo'
              ? 'The next redo is outside this database. Redo it from the page.'
              : 'The last change was outside this database. Undo it from the page.'
          );
        }
      },
      validateHostBatch: (direction) => {
        if (readOnly || !edit) return 'empty';
        if (editor.read.history.pending() !== null) return 'busy';
        if (direction === 'redo' && !editor.read.history.hasRedo()) {
          return editor.read.history().redos.length > 0 ? 'busy' : 'empty';
        }
        const history = editor.read.history();
        const entry = (direction === 'redo' ? history.redos : history.undos).at(
          -1
        );

        if (!entry) return 'empty';

        return isDatabaseHistoryEntry(entry, props.element.databaseId)
          ? 'allow'
          : 'outside-scope';
      },
    },
  });

  return (
    <EditorElement {...props} className={isPage ? 'my-0' : 'my-2'}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard and clipboard boundary isolating database grid controls from the host editor. */}
      <div
        {...foreignSurface.surfaceProps}
        aria-label={
          data.status === 'ready'
            ? data.database.title || 'Database'
            : 'Database'
        }
        className="group/database cursor-default select-none"
        data-database-boundary=""
        onCopy={stopClipboard}
        onCut={stopClipboard}
        onKeyDown={(event) => {
          event.stopPropagation();

          const mod = event.metaKey || event.ctrlKey;

          if (
            event.defaultPrevented ||
            isComposingKeyEvent(event) ||
            isTyping(event.target) ||
            (event.target instanceof Element &&
              event.target.closest('[role="menu"]')) ||
            !event.currentTarget.contains(event.target as Node)
          ) {
            return;
          }

          if (event.key === 'Tab' && !mod && !event.altKey) {
            if (leave(event.shiftKey ? 'previous' : 'next')) {
              event.preventDefault();
            }
          } else if (mod && event.key.toLowerCase() === 'a') {
            event.preventDefault();
          }

          foreignSurface.surfaceProps.onKeyDown(event);
        }}
        onPaste={stopClipboard}
        ref={(node) => {
          boundary.current = node;
          foreignSurface.attach(node);
        }}
        role="region"
      >
        {isPendingLink ? (
          readOnly ? (
            <p className="flex items-center gap-2 border-y border-border px-2 py-1.5 text-sm text-muted-foreground">
              <ArrowUpRightIcon className="size-3.5" />
              Linked view without a data source.
            </p>
          ) : (
            <LinkedSourcePicker databases={databases} onPick={linkSource} />
          )
        ) : data.status === 'ready' && effectiveView ? (
          <>
            {!isPage && (
              <div className="mb-1 flex min-w-0 items-center gap-1.5">
                <button
                  className="-mx-1 min-w-0 truncate rounded px-1 text-base font-semibold no-underline transition-colors hover:bg-accent"
                  onClick={() => data.openPage(data.database.id)}
                  type="button"
                >
                  {data.database.icon && (
                    <span className="mr-1">{data.database.icon}</span>
                  )}
                  {data.database.title || 'New database'}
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
                {data.saving && (
                  <span className="text-xs text-muted-foreground">Saving…</span>
                )}
              </div>
            )}
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-1.5">
              <DatabaseViewTabs
                activeView={effectiveView}
                database={data.database}
                edit={edit}
                onSelectView={selectView}
                saving={isPage && data.saving}
              />
              <DatabaseQueryToolbar
                canEditProperties={
                  edit !== null && effectiveView.layout !== 'chart'
                }
                className={
                  isQuietInline
                    ? 'opacity-0 transition-opacity group-hover/database:opacity-100 focus-within:opacity-100'
                    : undefined
                }
                edit={edit}
                filterBarOpen={filterBarVisible}
                groupBy={activeGroup?.id ?? null}
                onAddFilter={addFilterForProperty}
                onAddRow={edit ? addNewRow : undefined}
                onGroupByChange={setGroupBy}
                onPatchConfig={patchViewConfig}
                onPopoverOpenChange={setToolbarOpen}
                onSearchChange={handleSearchChange}
                onToggleFilterBar={() =>
                  setFilterBarCollapsed((collapsed) => !collapsed)
                }
                properties={data.database.properties}
                searchQuery={searchQuery}
                templates={data.database.templates}
                view={effectiveView}
              />
            </div>
            <DatabaseFilterBar
              collapsed={filterBarCollapsed}
              editingFilterId={editingFilterId}
              onAddFilter={addFilterForProperty}
              onEditingFilterChange={setEditingFilterId}
              onPatchConfig={patchViewConfig}
              properties={data.database.properties}
              view={effectiveView}
            />
            {(() => {
              const layoutProps: LayoutProps = {
                database: data.database,
                edit,
                groupBy: activeGroup,
                hasActiveQuery,
                onAddRow: edit ? addNewRow : undefined,
                onClearQuery: clearQuery,
                onPinRows: pinRows,
                openPage: data.openPage,
                pendingNewRowId,
                rows: viewRows,
                view: effectiveView,
              };

              switch (effectiveView.layout) {
                case 'board': {
                  return boardGroup ? (
                    <DatabaseBoard
                      database={data.database}
                      edit={edit}
                      groupBy={boardGroup}
                      hasActiveQuery={hasActiveQuery}
                      key={`${effectiveView.id}:${boardGroup.id}`}
                      onAddRow={edit ? addNewRow : undefined}
                      onClearQuery={clearQuery}
                      onPinRows={pinRows}
                      openPage={data.openPage}
                      pendingNewRowId={pendingNewRowId}
                      rows={viewRows}
                      view={effectiveView}
                    />
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground">
                      <span>
                        Add a select or status property to use Board view.
                      </span>
                      {edit && (
                        <button
                          className="rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                          onClick={() =>
                            edit.setView(effectiveView.id, { layout: 'table' })
                          }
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
                      key={effectiveView.id}
                      onPatchConfig={patchViewConfig}
                    />
                  );
                }
                case 'chart': {
                  return (
                    <DatabaseChart
                      {...layoutProps}
                      key={effectiveView.id}
                      onPatchConfig={patchViewConfig}
                    />
                  );
                }
                case 'gallery': {
                  return (
                    <DatabaseGallery {...layoutProps} key={effectiveView.id} />
                  );
                }
                case 'list': {
                  return (
                    <DatabaseList {...layoutProps} key={effectiveView.id} />
                  );
                }
                case 'timeline': {
                  return (
                    <DatabaseTimeline
                      {...layoutProps}
                      key={effectiveView.id}
                      onPatchConfig={patchViewConfig}
                    />
                  );
                }
                default: {
                  return (
                    <DatabaseTable
                      autoUpdating={data.autoUpdating}
                      database={data.database}
                      edit={edit}
                      groupBy={activeGroup}
                      hasActiveQuery={hasActiveQuery}
                      memory={memory}
                      onClearQuery={clearQuery}
                      onFilterProperty={addFilterForProperty}
                      onPatchConfig={patchViewConfig}
                      onPinRows={pinRows}
                      onSortProperty={sortByProperty}
                      openPage={data.openPage}
                      pendingNewRowId={pendingNewRowId}
                      rows={viewRows}
                      view={effectiveView}
                    />
                  );
                }
              }
            })()}
          </>
        ) : (
          <p className="flex items-center gap-2 border-y border-border px-2 py-1.5 text-sm text-muted-foreground">
            {data.status === 'ready' ? MESSAGES.loading : MESSAGES[data.status]}
            {data.status === 'error' && (
              <button
                className="underline hover:text-foreground"
                onClick={data.retry}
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
  DatabasePlugin.configure({ component: DatabaseElement }),
];
