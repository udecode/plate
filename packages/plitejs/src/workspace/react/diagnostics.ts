import { useCallback, useMemo, useSyncExternalStore } from 'react';

import type {
  DiagnosticFeedSnapshot,
  DiagnosticQuery,
  DiagnosticStore,
} from '../../diagnostics/types';

const serializeQuery = (query?: DiagnosticQuery): string => {
  if (!query) return '';

  const normalizeList = (v?: string | readonly string[]) =>
    v === undefined ? undefined : typeof v === 'string' ? [v] : [...v].sort();

  return JSON.stringify({
    blockKey: query.blockKey,
    code: query.code,
    docId: normalizeList(query.docId),
    minSeverity: query.minSeverity,
    owner: normalizeList(query.owner),
    root: query.root,
    severity: normalizeList(query.severity),
  });
};

/**
 * StrictMode-safe React subscription to a `DiagnosticStore` Problems feed.
 * Canonicalizes `query` so inline filter literals never trigger render loops.
 */
export const useWorkspaceProblems = (
  store: DiagnosticStore,
  query?: DiagnosticQuery
): DiagnosticFeedSnapshot => {
  const queryKey = serializeQuery(query);
  const stableQuery = useMemo<DiagnosticQuery | undefined>(
    () =>
      queryKey === '' ? undefined : (JSON.parse(queryKey) as DiagnosticQuery),
    [queryKey]
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) => store.subscribe(onStoreChange),
    [store]
  );

  const getSnapshot = useCallback(
    () => store.snapshot(stableQuery),
    [store, stableQuery]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
