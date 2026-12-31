import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../core';
import { useOptionalEditor } from '../../react';
import { createViews, type TableViews } from '../columnar-view';
import {
  type DatabaseId,
  databaseId,
  type RecordMeta,
  type RecordOp,
  type RecordSource,
  type SourceStatus,
  type ViewSnapshot,
  type ViewSpec,
  type WriteResult,
} from '../contract';
import { createDocRecordSource, type DocRecordOptions } from '../document';
import { type DatabaseHost, databaseHostFacet } from '../plugin';
import { createDatabaseKey } from '../schema';
import { writeWithHistory } from '../write-history';

export { copyCells, readPaste } from '../clipboard';

const quiet = () => () => {};
const nothing = () => null;

const HostContext =
  /*#__PURE__*/
  createContext<DatabaseHost | null>(null);
/** Props for DatabaseProvider. */
export interface DatabaseProviderProps {
  readonly host: DatabaseHost;
  readonly children?: ReactNode;
}
/** Says where the tables of the components inside of it are. It comes before the host of an editor. */
export const DatabaseProvider = ({ children, host }: DatabaseProviderProps) =>
  createElement(HostContext, { value: host }, children);
/** The host around this component, or the one that the editor has in its plugins. */
export function useDatabaseHost(): DatabaseHost | null {
  const editor = useOptionalEditor();
  const read = () => editor?.plugins.getFacet(databaseHostFacet) ?? null;
  const own = useSyncExternalStore(editor?.onConfigure ?? quiet, read, read);
  return useContext(HostContext) ?? own;
}

/** The table with this id. Null for an id that is none, and while the host has no table for it. */
export function useDatabaseSource(id: unknown): RecordSource | null {
  const host = useDatabaseHost();
  const name = databaseId(id);
  const subscribe = useCallback(
    (listener: () => void) => host?.subscribe?.(listener) ?? (() => {}),
    [host]
  );
  const read = () => (name && host?.source(name)) || null;
  return useSyncExternalStore(subscribe, read, read);
}

/** Current load status and metadata for a database source. */
export interface DatabaseMetadata {
  /** `missing` when there is no source. */
  readonly status: SourceStatus;
  readonly meta: RecordMeta | null;
}
/** The properties, the views and the status of a table. A change of rows does not draw the component again. */
export function useDatabaseMetadata(
  source: RecordSource | null
): DatabaseMetadata {
  const subscribe = useCallback(
    (listener: () => void) => source?.subscribe(listener) ?? (() => {}),
    [source]
  );
  const statusNow = () => source?.status ?? 'missing';
  const metaNow = () => source?.meta ?? null;
  return {
    status: useSyncExternalStore(subscribe, statusNow, statusNow),
    meta: useSyncExternalStore(subscribe, metaNow, metaNow),
  };
}

/** All views of a source share its columns. */
const tables = new WeakMap<RecordSource, TableViews>();
/**
 * React can drop a component before it listens, and tells nobody. A view without listeners costs its source nothing, so
 * such a view just goes away.
 */
function createViewStore(source: RecordSource, spec: ViewSpec) {
  const table = tables.get(source) ?? createViews(source);
  tables.set(source, table);
  const view = table.view(spec);
  return {
    get: () => view.get(),
    subscribe: (listener: () => void) => view.subscribe(listener),
  };
}
/**
 * The rows that a view shows, their groups and their aggregates, as one state of the table. Two components never show
 * different states. Keep `spec` with `useMemo`, because another object is another view.
 */
export function useDatabaseView(
  source: RecordSource | null,
  spec: ViewSpec
): ViewSnapshot | null {
  const store = useMemo(
    () => (source ? createViewStore(source, spec) : null),
    [source, spec]
  );
  const read = store?.get ?? nothing;
  return useSyncExternalStore(store?.subscribe ?? quiet, read, read);
}

/** Writes to a table and records the undo of it, in the history of the document or in the one of the host. */
export function useDatabaseWrite(
  source: RecordSource | null
): (ops: readonly RecordOp[]) => Promise<WriteResult> {
  const history = useDatabaseHost()?.history;
  return useCallback(
    async (ops) => {
      if (!source) {
        return { ok: false, code: 'NOT_LOADED', message: 'There is no table' };
      }
      const requestId = createDatabaseKey();
      return history
        ? writeWithHistory(source, history, ops, requestId)
        : source.write(ops, requestId);
    },
    [history, source]
  );
}

const ALL: ViewSpec = {};
/** Makes a hook for tables that an app finds by itself, without a host. */
export const createRecordViewHook = (
  find: (id: DatabaseId, editor: Editor | null) => RecordSource | null
) =>
  function useRecordView(id: DatabaseId, spec: ViewSpec = ALL) {
    const editor = useOptionalEditor();
    const source = useMemo(() => find(id, editor), [editor, id]);
    const snapshot = useDatabaseView(source, spec);
    return { source, snapshot, ...useDatabaseMetadata(source) };
  };
/** Makes a hook for tables inside of the document of the editor around a component. */
export function createDocDatabaseHook(
  optionsOf: (id: DatabaseId) => Omit<DocRecordOptions, 'datasetId'>
) {
  const known = new WeakMap<Editor, Map<DatabaseId, RecordSource>>();
  return createRecordViewHook((id, editor) => {
    if (!editor) return null;
    const sources = known.get(editor) ?? new Map<DatabaseId, RecordSource>();
    known.set(editor, sources);
    const source =
      sources.get(id) ??
      createDocRecordSource(editor, { ...optionsOf(id), datasetId: id });
    sources.set(id, source);
    return source;
  });
}
