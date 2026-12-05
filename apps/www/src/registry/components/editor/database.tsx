'use client';

import { type GridCell, isDatabaseHistoryEntry } from 'platejs/database';
import { DatabasePlugin, useDatabaseView } from 'platejs/database/react';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
  usePath,
  usePluginStore,
} from 'platejs/react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { DatabaseBoard } from './database-board';
import { DatabaseTable, isTyping } from './database-table';
import {
  DatabaseFilterBar,
  DatabaseQueryToolbar,
  DatabaseViewTabs,
} from './database-toolbar';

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
    groupBy,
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

  return (
    <EditorElement {...props} className={isPage ? 'my-0' : 'my-2'}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard and clipboard boundary isolating database grid controls from the host editor. */}
      <div
        aria-label={
          data.status === 'ready'
            ? data.database.title || 'Database'
            : 'Database'
        }
        className="group/database select-none"
        contentEditable={false}
        data-database-boundary=""
        data-editor-root-chrome-ignore="true"
        onCopy={stopClipboard}
        onCut={stopClipboard}
        onKeyDown={(event) => {
          event.stopPropagation();

          const mod = event.metaKey || event.ctrlKey;

          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            isTyping(event.target) ||
            (event.target instanceof Element &&
              event.target.closest('[role="menu"]')) ||
            !event.currentTarget.contains(event.target as Node)
          ) {
            return;
          }
          const key = event.key.toLowerCase();
          const redo =
            (mod && event.shiftKey && key === 'z') ||
            (event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'y');
          const undo = mod && !event.shiftKey && key === 'z';

          if (!event.altKey && (undo || redo)) {
            event.preventDefault();
            if (readOnly || !edit) return;
            if (editor.read.history.pending() !== null) {
              toast.error('Still saving the last change.');

              return;
            }
            if (redo && !editor.read.history.hasRedo()) {
              if (editor.read.history().redos.length > 0) {
                toast.error('Still saving the last change.');
              }

              return;
            }
            const history = editor.read.history();
            const entry = (redo ? history.redos : history.undos).at(-1);

            if (!entry) return;

            if (!isDatabaseHistoryEntry(entry, props.element.databaseId)) {
              toast.error(
                redo
                  ? 'The next redo is outside this database. Redo it from the page.'
                  : 'The last change was outside this database. Undo it from the page.'
              );
            } else if (
              editor.api.history[redo ? 'redo' : 'undo']().status === 'busy'
            ) {
              toast.error('Still saving the last change.');
            }
          } else if (event.key === 'Tab' && !mod && !event.altKey) {
            if (leave(event.shiftKey ? 'previous' : 'next')) {
              event.preventDefault();
            }
          } else if (event.key === 'Escape') {
            if (leave('block')) event.preventDefault();
          } else if (mod && event.key.toLowerCase() === 'a') {
            event.preventDefault();
          }
        }}
        onPaste={stopClipboard}
        ref={boundary}
        role="region"
      >
        {data.status === 'ready' && effectiveView ? (
          <>
            {!isPage && (
              <div className="mb-1 flex items-center gap-2">
                <button
                  className="text-base font-semibold hover:underline"
                  onClick={() => data.openPage(data.database.id)}
                  type="button"
                >
                  {data.database.icon && (
                    <span className="mr-1">{data.database.icon}</span>
                  )}
                  {data.database.title || 'New database'}
                </button>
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
                  edit !== null && effectiveView.layout === 'table'
                }
                className={
                  isQuietInline
                    ? 'opacity-0 transition-opacity group-hover/database:opacity-100 focus-within:opacity-100'
                    : undefined
                }
                filterBarOpen={filterBarVisible}
                onAddFilter={addFilterForProperty}
                onAddRow={edit ? addNewRow : undefined}
                onPatchConfig={patchViewConfig}
                onPopoverOpenChange={setToolbarOpen}
                onSearchChange={handleSearchChange}
                onToggleFilterBar={() =>
                  setFilterBarCollapsed((collapsed) => !collapsed)
                }
                properties={data.database.properties}
                searchQuery={searchQuery}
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
            {effectiveView.layout === 'board' ? (
              groupBy ? (
                <DatabaseBoard
                  database={data.database}
                  edit={edit}
                  groupBy={groupBy}
                  hasActiveQuery={hasActiveQuery}
                  key={`${effectiveView.id}:${groupBy.id}`}
                  onClearQuery={clearQuery}
                  onPinRows={pinRows}
                  openPage={data.openPage}
                  pendingNewRowId={pendingNewRowId}
                  rows={viewRows}
                  view={effectiveView}
                />
              ) : (
                <div className="flex items-center justify-between rounded border border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground">
                  <span>Add a select property to use Board view.</span>
                  {edit && (
                    <button
                      className="rounded border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                      onClick={() =>
                        edit.setView(effectiveView.id, { layout: 'table' })
                      }
                      type="button"
                    >
                      Switch to Table
                    </button>
                  )}
                </div>
              )
            ) : (
              <DatabaseTable
                database={data.database}
                edit={edit}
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
            )}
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
