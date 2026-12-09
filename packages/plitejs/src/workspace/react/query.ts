import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import type {
  DocHierarchyResult,
  DocHierarchySpec,
  DocSearchPage,
  DocSearchSpec,
  InferLiveQueryData,
  LiveQuerySpec,
  WorkspaceLiveQuerySnapshot,
  WorkspaceLiveQueryStatus,
  WorkspaceQueryStore,
} from '../query/types';

/** Reactive query spec accepted by `useWorkspaceQuery`. */
export type UseWorkspaceQuerySpec =
  | LiveQuerySpec
  | Readonly<{ kind: 'search' } & Omit<DocSearchSpec, 'cursor' | 'signal'>>
  | Readonly<{ kind: 'hierarchy' } & Omit<DocHierarchySpec, 'signal'>>;

/** Inferred `data` type returned by `useWorkspaceQuery`. */
export type InferWorkspaceQueryData<TSpec extends UseWorkspaceQuerySpec> =
  TSpec extends Readonly<{ kind: 'search' }>
    ? DocSearchPage
    : TSpec extends Readonly<{ kind: 'hierarchy' }>
      ? DocHierarchyResult
      : TSpec extends LiveQuerySpec
        ? InferLiveQueryData<TSpec>
        : never;

/** Immutable snapshot returned by `useWorkspaceQuery`. */
export type UseWorkspaceQueryResult<TData> = Readonly<{
  data: TData | undefined;
  error: unknown;
  indexGeneration: number;
  isFetching: boolean;
  status: WorkspaceLiveQueryStatus;
  totalCount: number | undefined;
}>;

const IDLE_RESULT: UseWorkspaceQueryResult<never> = Object.freeze({
  data: undefined,
  error: null,
  indexGeneration: 0,
  isFetching: false,
  status: 'idle',
  totalCount: undefined,
});

const LOADING_RESULT: UseWorkspaceQueryResult<never> = Object.freeze({
  data: undefined,
  error: null,
  indexGeneration: 0,
  isFetching: true,
  status: 'loading',
  totalCount: undefined,
});

const canonicalSpecKey = (value: unknown, seen = new Set<object>()): string => {
  if (value === null) return 'null';
  if (value === undefined) return 'undef';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'num:NaN';
    if (value === Number.POSITIVE_INFINITY) return 'num:Inf';
    if (value === Number.NEGATIVE_INFINITY) return 'num:-Inf';

    return `num:${String(value === 0 ? 0 : value)}`;
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return `bigint:${value.toString()}`;
  if (typeof value === 'symbol') return `sym:${String(value)}`;
  if (typeof value === 'function') return 'fn';
  if (typeof value === 'object') {
    if (seen.has(value)) return 'cycle';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalSpecKey(item, seen)).join(',')}]`;
      }
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      const parts: string[] = [];

      for (const key of keys) {
        const entry = obj[key];

        if (entry !== undefined) {
          parts.push(`${JSON.stringify(key)}:${canonicalSpecKey(entry, seen)}`);
        }
      }

      return `{${parts.join(',')}}`;
    } finally {
      seen.delete(value);
    }
  }

  return 'other';
};

const isAsyncQuerySpec = (
  spec: UseWorkspaceQuerySpec
): spec is
  | Readonly<{ kind: 'hierarchy' } & Omit<DocHierarchySpec, 'signal'>>
  | Readonly<{ kind: 'search' } & Omit<DocSearchSpec, 'cursor' | 'signal'>> =>
  'kind' in spec && (spec.kind === 'search' || spec.kind === 'hierarchy');

const toHookResult = <TData>(
  snap: WorkspaceLiveQuerySnapshot<TData>
): UseWorkspaceQueryResult<TData> =>
  Object.freeze({
    data: snap.data,
    error: snap.error,
    indexGeneration: snap.indexGeneration,
    isFetching: snap.status === 'loading',
    status: snap.status,
    totalCount: snap.status === 'ready' ? snap.totalCount : undefined,
  });

interface HookQueryState {
  activeKey: string | null;
  activeStore: WorkspaceQueryStore | null;
  lastLiveSnap: WorkspaceLiveQuerySnapshot<unknown> | null;
  listeners: Set<() => void>;
  result: UseWorkspaceQueryResult<unknown>;
}

const bindWorkspaceQuerySubscription = (
  store: WorkspaceQueryStore | null | undefined,
  specKey: string | null,
  activeSpec: UseWorkspaceQuerySpec | null,
  state: HookQueryState
): (() => void) => {
  const notify = () => {
    for (const listener of [...state.listeners]) {
      listener();
    }
  };

  if (store == null || specKey === null || activeSpec === null) {
    const changed =
      state.activeStore !== null ||
      state.activeKey !== null ||
      state.result !== IDLE_RESULT;

    state.activeStore = null;
    state.activeKey = null;
    state.lastLiveSnap = null;
    state.result = IDLE_RESULT;
    if (changed) notify();

    return () => {};
  }

  state.activeStore = store;
  state.activeKey = specKey;
  state.lastLiveSnap = null;

  if (!isAsyncQuerySpec(activeSpec)) {
    let view: {
      close: () => void;
      snapshot: () => WorkspaceLiveQuerySnapshot<unknown>;
      subscribe: (listener: () => void) => () => void;
    } | null = null;
    let unsub = () => {};

    try {
      view = store.watch(activeSpec);
      const liveView = view;
      const syncFromView = () => {
        const snap = liveView.snapshot();

        if (snap === state.lastLiveSnap) return;
        state.lastLiveSnap = snap;
        state.result = toHookResult(snap);
        notify();
      };

      syncFromView();
      unsub = liveView.subscribe(syncFromView);
    } catch (error) {
      state.result = Object.freeze({
        data: undefined,
        error,
        indexGeneration: 0,
        isFetching: false,
        status: 'error',
        totalCount: undefined,
      });
      notify();
    }

    return () => {
      unsub();
      view?.close();
    };
  }

  state.result = LOADING_RESULT;
  notify();

  let disposed = false;
  let inFlight = false;
  let rerunQueued = false;
  let activeController: AbortController | null = null;

  const runAsyncQuery = async () => {
    if (disposed) return;
    if (inFlight) {
      rerunQueued = true;

      return;
    }
    inFlight = true;
    rerunQueued = false;

    const controller = new AbortController();

    activeController = controller;
    const { signal } = controller;

    try {
      let nextResult: UseWorkspaceQueryResult<unknown>;

      if (activeSpec.kind === 'search') {
        const { kind: _kind, ...searchSpec } = activeSpec;
        const page = await store.searchDocs({ ...searchSpec, signal });

        if (disposed || signal.aborted) return;
        nextResult = Object.freeze({
          data: page,
          error: null,
          indexGeneration: page.indexGeneration,
          isFetching: false,
          status: 'ready',
          totalCount: page.totalCount,
        });
      } else {
        const { kind: _kind, ...hierarchySpec } = activeSpec;
        const hierarchy = await store.queryHierarchy({
          ...hierarchySpec,
          signal,
        });

        if (disposed || signal.aborted) return;
        nextResult = Object.freeze({
          data: hierarchy,
          error: null,
          indexGeneration: hierarchy.indexGeneration,
          isFetching: false,
          status: 'ready',
          totalCount: undefined,
        });
      }
      state.result = nextResult;
      notify();
    } catch (error) {
      if (disposed || signal.aborted) return;
      state.result = Object.freeze({
        data: undefined,
        error,
        indexGeneration: state.result.indexGeneration,
        isFetching: false,
        status: 'error',
        totalCount: undefined,
      });
      notify();
    } finally {
      inFlight = false;
      activeController = null;
      if (!disposed && rerunQueued) {
        rerunQueued = false;
        void runAsyncQuery();
      }
    }
  };

  void runAsyncQuery();

  let unsubStore = () => {};

  try {
    unsubStore = store.subscribe((event) => {
      if (disposed) return;
      if (event.rebuilt || event.changedDocIds.length > 0) {
        void runAsyncQuery();
      }
    });
  } catch {
    // Store already closed before subscribing.
  }

  return () => {
    disposed = true;
    unsubStore();
    activeController?.abort();
  };
};

/**
 * Single StrictMode-safe React subscription hook over `WorkspaceQueryStore`.
 * - `LiveQuerySpec` runs via `store.watch(spec)` (refcounted pure-TS Z-set IVM, `useSyncExternalStore`).
 * - `{ kind: 'search' }` and `{ kind: 'hierarchy' }` run single-flight reactive SQLite queries with 1 trailing run.
 * - Passing `null` or `undefined` for `store` or `spec` returns a stable `'idle'` result.
 */
export function useWorkspaceQuery<const TSpec extends UseWorkspaceQuerySpec>(
  store: WorkspaceQueryStore | null | undefined,
  spec: TSpec | null | undefined
): UseWorkspaceQueryResult<InferWorkspaceQueryData<TSpec>> {
  const specKey = store != null && spec != null ? canonicalSpecKey(spec) : null;

  const stateRef = useRef<HookQueryState | null>(null);
  const latestSpecRef = useRef<UseWorkspaceQuerySpec | null>(spec ?? null);
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const activeStoreRef = useRef<WorkspaceQueryStore | null>(null);

  const ensureState = () => {
    stateRef.current ??= {
      activeKey: null,
      activeStore: null,
      lastLiveSnap: null,
      listeners: new Set(),
      result: IDLE_RESULT,
    };

    return stateRef.current;
  };

  useEffect(() => {
    latestSpecRef.current = spec ?? null;
  });

  // Open-before-close when switching specs on the same store so shared source
  // tables and warm AVL interval indexes stay hydrated across viewport changes.
  useEffect(() => {
    const prevCleanup = activeCleanupRef.current;
    const sameStore = store != null && activeStoreRef.current === store;

    if (sameStore) {
      const nextCleanup = bindWorkspaceQuerySubscription(
        store,
        specKey,
        latestSpecRef.current,
        ensureState()
      );

      prevCleanup?.();
      activeCleanupRef.current = nextCleanup;
      activeStoreRef.current = store;
    } else {
      prevCleanup?.();
      activeCleanupRef.current = bindWorkspaceQuerySubscription(
        store,
        specKey,
        latestSpecRef.current,
        ensureState()
      );
      activeStoreRef.current = store ?? null;
    }
  }, [store, specKey]);

  useEffect(
    () => () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
      activeStoreRef.current = null;
    },
    []
  );

  const subscribe = useCallback((onStoreChange: () => void) => {
    const state = ensureState();

    state.listeners.add(onStoreChange);

    return () => {
      state.listeners.delete(onStoreChange);
    };
  }, []);

  const getSnapshot = useCallback((): UseWorkspaceQueryResult<
    InferWorkspaceQueryData<TSpec>
  > => {
    if (store == null || specKey === null) {
      return IDLE_RESULT;
    }
    const state = stateRef.current;

    if (!state || state.activeStore !== store || state.activeKey !== specKey) {
      return LOADING_RESULT;
    }

    return state.result as UseWorkspaceQueryResult<
      InferWorkspaceQueryData<TSpec>
    >;
  }, [store, specKey]);

  const getServerSnapshot = useCallback(
    (): UseWorkspaceQueryResult<InferWorkspaceQueryData<TSpec>> =>
      store == null || specKey === null ? IDLE_RESULT : LOADING_RESULT,
    [store, specKey]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
