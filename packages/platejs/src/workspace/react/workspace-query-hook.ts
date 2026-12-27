import { useMemo, useState, useSyncExternalStore } from 'react';

const shapeFilterFnIds = new WeakMap<(...args: never[]) => unknown, number>();
let nextShapeFilterFnId = 1;

export function serializeShapeValue(
  value: unknown,
  seen: WeakSet<object>
): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'num:NaN';
    if (!Number.isFinite(value)) {
      return value > 0 ? 'num:Inf' : 'num:-Inf';
    }
    if (Object.is(value, -0)) return 'num:-0';
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') return `bigint:${value.toString()}`;
  if (typeof value === 'symbol') return `sym:${String(value)}`;
  if (typeof value === 'function') {
    const fn = value as (...args: never[]) => unknown;
    let id = shapeFilterFnIds.get(fn);
    if (id === undefined) {
      id = nextShapeFilterFnId;
      nextShapeFilterFnId += 1;
      shapeFilterFnIds.set(fn, id);
    }
    return `fn:${id}`;
  }
  if (typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? 'date:NaN' : `date:${time}`;
  }
  if (value instanceof RegExp) {
    return `re:${JSON.stringify(value.source)}/${value.flags}`;
  }
  if (seen.has(value)) return '"[cycle]"';
  seen.add(value);
  try {
    if (value instanceof Set) {
      const items = [...value]
        .map((item) => serializeShapeValue(item, seen))
        .sort();
      return `set:[${items.join(',')}]`;
    }
    if (value instanceof Map) {
      const entries = [...value.entries()]
        .map(
          ([k, v]) =>
            `${serializeShapeValue(k, seen)}=>${serializeShapeValue(v, seen)}`
        )
        .sort();
      return `map:[${entries.join(',')}]`;
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => serializeShapeValue(item, seen)).join(',')}]`;
    }
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const parts: string[] = [];
    for (const key of keys) {
      if (rec[key] === undefined) continue;
      parts.push(
        `${JSON.stringify(key)}:${serializeShapeValue(rec[key], seen)}`
      );
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

export function useStableKeyedValue<TValue, TKey extends string | null>(
  key: TKey,
  value: TValue
): TValue {
  const [entry, setEntry] = useState<{
    readonly key: TKey;
    readonly value: TValue;
  }>(() => ({ key, value }));
  if (entry.key !== key) {
    setEntry({ key, value });
  }
  return entry.key === key ? entry.value : value;
}

type WorkspaceQueryStoreLike<TData> = Readonly<{
  aggregateRecords?: (spec: any) => Promise<TData>;
  queryDocs?: (spec: any) => Promise<TData>;
  queryRecords?: (spec: any) => Promise<TData>;
  searchDocs?: (spec: any) => Promise<TData>;
  subscribeChanges?: (listener: () => void) => () => void;
}>;

type WorkspaceQueryHookSnapshot<TData> = Readonly<{
  data: TData | undefined;
  error: unknown;
  status: 'error' | 'idle' | 'loading' | 'ready';
}>;

type WorkspaceQuerySpecLike = Readonly<{
  readonly kind?: string;
  readonly [key: string]: unknown;
}>;

function createWorkspaceQuerySubscription<TData>(
  store: WorkspaceQueryStoreLike<TData> | null | undefined,
  spec: WorkspaceQuerySpecLike | null | undefined
) {
  const idleSnap: WorkspaceQueryHookSnapshot<TData> = Object.freeze({
    data: undefined,
    error: undefined,
    status: 'idle' as const,
  });
  if (!store || !spec) {
    return {
      getSnapshot: () => idleSnap,
      subscribe: () => () => {},
    };
  }
  let current: WorkspaceQueryHookSnapshot<TData> = Object.freeze({
    data: undefined,
    error: undefined,
    status: 'loading' as const,
  });
  const listeners = new Set<() => void>();
  const emit = (next: WorkspaceQueryHookSnapshot<TData>) => {
    current = next;
    for (const l of listeners) l();
  };
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      let cancelled = false;
      let requestSeq = 0;
      const run = async () => {
        requestSeq += 1;
        const seq = requestSeq;
        try {
          let data: TData | undefined;
          switch (spec.kind) {
            case 'aggregate': {
              data = await store.aggregateRecords?.(spec);
              break;
            }
            case 'records': {
              data = await store.queryRecords?.(spec);
              break;
            }
            case 'search': {
              data = await store.searchDocs?.(spec);
              break;
            }
            default: {
              data = await store.queryDocs?.(spec);
              break;
            }
          }
          if (!cancelled && seq === requestSeq) {
            emit(
              Object.freeze({
                data,
                error: undefined,
                status: 'ready' as const,
              })
            );
          }
        } catch (error) {
          if (!cancelled && seq === requestSeq) {
            emit(
              Object.freeze({
                data: undefined,
                error,
                status: 'error' as const,
              })
            );
          }
        }
      };
      void run();
      const unsub = store.subscribeChanges?.(() => {
        void run();
      });
      return () => {
        cancelled = true;
        listeners.delete(listener);
        unsub?.();
      };
    },
  };
}

/** Subscribes a React component to reactive queries against a `WorkspaceQueryStore`. */
export function useWorkspaceQuery(
  store: WorkspaceQueryStoreLike<unknown> | null | undefined,
  spec: WorkspaceQuerySpecLike | null | undefined
): WorkspaceQueryHookSnapshot<unknown> {
  const specKey = useMemo(
    () =>
      store != null && spec != null
        ? serializeShapeValue(spec, new WeakSet())
        : null,
    [spec, store]
  );
  const stableSpec = useStableKeyedValue(specKey, spec);

  const querySub = useMemo(
    () => createWorkspaceQuerySubscription(store, specKey ? stableSpec : null),
    [specKey, stableSpec, store]
  );

  return useSyncExternalStore(
    querySub.subscribe,
    querySub.getSnapshot,
    querySub.getSnapshot
  );
}
