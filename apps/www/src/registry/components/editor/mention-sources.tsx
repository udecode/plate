'use client';

import type { Transaction } from 'platejs';
import * as React from 'react';

export type MentionSourceItem = {
  description?: string;
  group?: string;
  icon?: React.ReactNode;
  keywords?: readonly string[];
  label: string;
  /** Replaces the default mention insert, e.g. to insert a chip or block. */
  onSelect?: (tx: Transaction) => void;
  preview?: string;
  ref: string;
};

export type MentionContextSource = {
  icon?: React.ReactNode;
  id: string;
  items: readonly MentionSourceItem[];
  label: string;
  /** Optional async source search with abort and stale-result protection. */
  search?: (
    query: string,
    signal: AbortSignal
  ) => Promise<readonly MentionSourceItem[]>;
};

type SearchableSource = MentionContextSource &
  Required<Pick<MentionContextSource, 'search'>>;

const NO_ITEMS: readonly MentionSourceItem[] = [];

const MentionSourcesContext = React.createContext<
  readonly MentionContextSource[] | undefined
>(undefined);

/** Supplies live `@` context groups (`Docs`, `People`) to every mention menu below. */
export function MentionSourcesProvider({
  children,
  sources,
}: {
  children: React.ReactNode;
  sources?: readonly MentionContextSource[];
}) {
  return (
    <MentionSourcesContext.Provider value={sources}>
      {children}
    </MentionSourcesContext.Provider>
  );
}

export const useMentionSources = () => React.useContext(MentionSourcesContext);

/** The first item for each ref, also found by its ref, description and keywords. */
export const toMentionOptions = (items: readonly MentionSourceItem[]) => {
  const options = new Map<
    string,
    MentionSourceItem & { keywords: readonly string[] }
  >();

  for (const item of items) {
    if (options.has(item.ref)) continue;
    options.set(item.ref, {
      ...item,
      keywords: [
        item.ref,
        ...(item.description ? [item.description] : []),
        ...(item.keywords ?? []),
      ],
    });
  }

  return [...options.values()];
};

const sourceSearchIds = new WeakMap<(...args: never[]) => unknown, number>();
let nextSourceSearchId = 1;

const getSourceSearchId = (fn: (...args: never[]) => unknown): number => {
  const existing = sourceSearchIds.get(fn);

  if (existing !== undefined) return existing;

  const id = nextSourceSearchId;

  nextSourceSearchId += 1;
  sourceSearchIds.set(fn, id);

  return id;
};

/** Resolves to no items when the source fails, times out or is aborted. */
const searchSource = (
  source: SearchableSource,
  query: string,
  timeoutMs: number,
  signal: AbortSignal
) =>
  new Promise<readonly MentionSourceItem[]>((resolve) => {
    const controller = new AbortController();
    const settle = (items: readonly MentionSourceItem[]) => {
      clearTimeout(timer);
      resolve(items);
    };
    const stop = () => {
      controller.abort();
      settle(NO_ITEMS);
    };
    const timer = setTimeout(stop, timeoutMs);

    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve()
      .then(() => source.search(query, controller.signal))
      .then(
        (found) =>
          settle(
            Array.isArray(found)
              ? found.map((item) => ({
                  ...item,
                  group: item.group ?? source.label,
                  icon: item.icon ?? source.icon,
                }))
              : NO_ITEMS
          ),
        () => settle(NO_ITEMS)
      );
  });

/** Runs every source search for the query, keeping only the latest answer. */
export function useMentionSourceSearch({
  activeSourceId,
  enabled,
  query,
  sources,
  timeoutMs,
}: Readonly<{
  activeSourceId: string | null;
  enabled: boolean;
  query: string;
  sources?: readonly MentionContextSource[];
  timeoutMs: number;
}>): { isSearching: boolean; items: readonly MentionSourceItem[] } {
  const [result, setResult] = React.useState({ items: NO_ITEMS, scope: '' });
  const searchable = (sources ?? []).filter(
    (source): source is SearchableSource =>
      source.search !== undefined &&
      (!activeSourceId || source.id === activeSourceId)
  );
  const searchableRef = React.useRef(searchable);

  React.useLayoutEffect(() => {
    searchableRef.current = searchable;
  });

  const scope = [
    activeSourceId ?? '',
    query,
    ...searchable.map(
      (source) => `${source.id}:${getSourceSearchId(source.search)}`
    ),
  ].join('\0');
  const active = enabled && searchable.length > 0;

  React.useEffect(() => {
    if (!active) return undefined;

    const controller = new AbortController();

    void Promise.all(
      searchableRef.current.map((source) =>
        searchSource(source, query, timeoutMs, controller.signal)
      )
    ).then((batches) => {
      if (!controller.signal.aborted) {
        setResult({ items: batches.flat(), scope });
      }
    });

    return () => controller.abort();
  }, [active, query, scope, timeoutMs]);

  return {
    isSearching: active && result.scope !== scope,
    items: result.scope === scope ? result.items : NO_ITEMS,
  };
}
