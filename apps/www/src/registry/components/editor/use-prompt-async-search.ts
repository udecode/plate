'use client';

import type { PromptEditorItem } from 'platejs/agent/prompt';
import * as React from 'react';

import {
  EMPTY_ITEMS,
  getFunctionId,
  type PromptContextSource,
} from './prompt-editor-types';

type SearchableSource = PromptContextSource & {
  search: NonNullable<PromptContextSource['search']>;
};

/**
 * Shared async source search, timeout, abort, sequence-guard, and deduplication
 * hook for `@` context sources and `#` reference sources in `PromptEditor`.
 */
export function usePromptAsyncSearch({
  activeSourceId = null,
  query,
  recordResolvedItems,
  searchTimeoutMs,
  sources,
  staticItems = EMPTY_ITEMS,
}: {
  activeSourceId?: string | null;
  query: string;
  recordResolvedItems?: (items: readonly PromptEditorItem[]) => void;
  searchTimeoutMs: number;
  sources: readonly PromptContextSource[];
  staticItems?: readonly PromptEditorItem[];
}) {
  const [asyncState, setAsyncState] = React.useState<{
    items: readonly PromptEditorItem[];
    scope: string;
  }>({ items: EMPTY_ITEMS, scope: '' });
  const searchSeqRef = React.useRef(0);
  const recordResolvedRef = React.useRef(recordResolvedItems);

  React.useLayoutEffect(() => {
    recordResolvedRef.current = recordResolvedItems;
  });

  const activeSources = React.useMemo(
    () =>
      activeSourceId
        ? sources.filter((source) => source.id === activeSourceId)
        : sources,
    [activeSourceId, sources]
  );

  const searchableSources = React.useMemo(
    () =>
      activeSources.filter(
        (source): source is SearchableSource =>
          typeof source.search === 'function'
      ),
    [activeSources]
  );
  const searchableSourcesRef = React.useRef(searchableSources);

  React.useLayoutEffect(() => {
    searchableSourcesRef.current = searchableSources;
  });

  const searchableSignature = searchableSources
    .map((source) => `${source.id}:${getFunctionId(source.search)}`)
    .join('\0');
  const searchScope = `${activeSourceId ?? ''}\0${query}\0${searchableSignature}`;
  const isSearching =
    searchableSources.length > 0 && asyncState.scope !== searchScope;
  const asyncItems =
    asyncState.scope === searchScope ? asyncState.items : EMPTY_ITEMS;

  React.useEffect(() => {
    const currentSources = searchableSourcesRef.current;

    if (currentSources.length === 0) return undefined;

    searchSeqRef.current += 1;
    const seq = searchSeqRef.current;
    let disposed = false;
    const controllers: AbortController[] = [];
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const runSource = (
      source: SearchableSource
    ): Promise<readonly PromptEditorItem[]> => {
      const controller = new AbortController();

      controllers.push(controller);

      return new Promise((resolve) => {
        let settled = false;
        const finish = (found: readonly PromptEditorItem[]) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(found);
        };
        const timer = setTimeout(() => {
          controller.abort();
          finish(EMPTY_ITEMS);
        }, searchTimeoutMs);

        timers.push(timer);

        Promise.resolve()
          .then(() => source.search(query, controller.signal))
          .then(
            (found) => {
              if (controller.signal.aborted || !Array.isArray(found)) {
                finish(EMPTY_ITEMS);

                return;
              }
              finish(
                found.map((item) => ({
                  ...item,
                  group: item.group ?? source.label,
                }))
              );
            },
            () => {
              finish(EMPTY_ITEMS);
            }
          );
      });
    };

    void Promise.all(currentSources.map(runSource)).then((batches) => {
      if (disposed || searchSeqRef.current !== seq) return;

      const collected = batches.flat();

      recordResolvedRef.current?.(collected);
      setAsyncState({ items: collected, scope: searchScope });
    });

    return () => {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      for (const controller of controllers) controller.abort();
      searchSeqRef.current += 1;
    };
  }, [
    activeSourceId,
    query,
    searchScope,
    searchTimeoutMs,
    searchableSignature,
  ]);

  const combinedItems = React.useMemo(() => {
    const seen = new Set<string>();
    const merged: PromptEditorItem[] = [];
    const pushItem = (item: PromptEditorItem) => {
      if (seen.has(item.ref)) return;
      seen.add(item.ref);
      merged.push(item);
    };

    if (!activeSourceId) {
      for (const item of staticItems) pushItem(item);
    }
    for (const source of activeSources) {
      for (const item of source.items ?? EMPTY_ITEMS) {
        pushItem({ ...item, group: item.group ?? source.label });
      }
    }
    if (searchableSources.length > 0) {
      for (const item of asyncItems) pushItem(item);
    }

    return merged;
  }, [
    activeSourceId,
    activeSources,
    asyncItems,
    searchableSources.length,
    staticItems,
  ]);

  return {
    activeSources,
    combinedItems,
    isSearching,
  };
}
