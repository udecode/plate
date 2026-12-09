import { type Editor, type NodeKey, PathApi } from '../index';
import { createSearchCursor } from './cursor';
import type {
  ForeignSearchHit,
  ForeignSearchMatch,
  ForeignSearchSource,
  SearchMatch,
  SearchOptions,
} from './types';

type RegisteredForeignSource = Readonly<{
  order: number;
  source: ForeignSearchSource;
  unsubscribe?: () => void;
}>;

type ForeignSearchState = Readonly<{
  activeForeignIndex: number;
  activeForeignMatch: ForeignSearchMatch | null;
  matches: readonly ForeignSearchMatch[];
}>;

export type ForeignSearchManager = Readonly<{
  clear: () => void;
  destroy: () => void;
  matches: () => readonly ForeignSearchMatch[];
  query: (query: string, options: SearchOptions, failed: boolean) => void;
  register: (source: ForeignSearchSource) => () => void;
  reorder: () => void;
  replace: (id: string, replacement: string) => boolean;
  reveal: (id: string) => boolean;
  setActiveForeignIndex: (index: number) => void;
  state: () => ForeignSearchState;
}>;

const EMPTY_FOREIGN_MATCHES: readonly ForeignSearchMatch[] = Object.freeze([]);

const safeCall = <T>(fn: (() => T) | undefined, fallback: T): T => {
  if (!fn) return fallback;
  try {
    return fn();
  } catch {
    return fallback;
  }
};

export const createForeignSearchManager = (
  editor: Editor,
  onChange: () => void
): ForeignSearchManager => {
  const sources = new Map<string, RegisteredForeignSource>();
  const hitsBySource = new Map<string, readonly ForeignSearchHit[]>();
  let nextOrder = 0;
  let lastQuery = '';
  let lastOptions: SearchOptions = {
    caseSensitive: false,
    regexp: false,
    wholeWord: false,
  };
  let lastFailed = false;
  let currentMatches: readonly ForeignSearchMatch[] = EMPTY_FOREIGN_MATCHES;
  let activeForeignIndex = -1;
  let destroyed = false;

  const resolveAnchorPath = (key: NodeKey | undefined) => {
    if (!key) return null;
    try {
      return editor.read.nodes.path(key) ?? null;
    } catch {
      return null;
    }
  };

  const syncHighlights = () => {
    const activeMatch =
      activeForeignIndex >= 0
        ? (currentMatches[activeForeignIndex] ?? null)
        : null;

    for (const { source } of sources.values()) {
      const hits = hitsBySource.get(source.id) ?? [];

      if (hits.length === 0) {
        safeCall(() => source.clearHighlights?.(), undefined);
      } else {
        const activeId =
          activeMatch && activeMatch.sourceId === source.id
            ? activeMatch.matchId
            : null;

        safeCall(() => source.highlight?.(hits, activeId), undefined);
      }
    }
  };

  const recompute = (notify: boolean) => {
    if (destroyed) return;

    if (!lastQuery || lastFailed || sources.size === 0) {
      const hadMatches = currentMatches.length > 0 || activeForeignIndex !== -1;

      hitsBySource.clear();
      currentMatches = EMPTY_FOREIGN_MATCHES;
      activeForeignIndex = -1;
      for (const { source } of sources.values()) {
        safeCall(() => source.clearHighlights?.(), undefined);
      }
      if (notify && hadMatches) onChange();
      return;
    }

    const prevActiveId =
      activeForeignIndex >= 0
        ? (currentMatches[activeForeignIndex]?.id ?? null)
        : null;

    const ordered = [...sources.values()]
      .map((entry) => ({
        entry,
        path: resolveAnchorPath(entry.source.anchorNodeKey),
      }))
      .sort((a, b) => {
        if (a.path && b.path) {
          const cmp = PathApi.compare(a.path, b.path);

          if (cmp !== 0) return cmp;
        } else if (a.path) {
          return -1;
        } else if (b.path) {
          return 1;
        }

        return a.entry.order - b.entry.order;
      });

    const nextMatches: ForeignSearchMatch[] = [];

    hitsBySource.clear();
    for (const { entry } of ordered) {
      const { source } = entry;
      const rawHits = safeCall(
        () => source.query(lastQuery, lastOptions),
        [] as readonly ForeignSearchHit[]
      );
      const frozenHits = Object.freeze(
        rawHits.map((hit) =>
          Object.freeze({
            ...(hit.from !== undefined ? { from: hit.from } : {}),
            id: hit.id,
            text: hit.text,
            ...(hit.to !== undefined ? { to: hit.to } : {}),
          })
        )
      );

      hitsBySource.set(source.id, frozenHits);
      for (const hit of frozenHits) {
        nextMatches.push(
          Object.freeze({
            ...(source.anchorNodeKey !== undefined
              ? { anchorNodeKey: source.anchorNodeKey }
              : {}),
            ...(hit.from !== undefined ? { from: hit.from } : {}),
            id: `${source.id.length}:${source.id}:${hit.id}`,
            matchId: hit.id,
            sourceId: source.id,
            text: hit.text,
            ...(hit.to !== undefined ? { to: hit.to } : {}),
          })
        );
      }
    }

    currentMatches =
      nextMatches.length > 0
        ? Object.freeze(nextMatches)
        : EMPTY_FOREIGN_MATCHES;

    if (currentMatches.length === 0) {
      activeForeignIndex = -1;
    } else if (prevActiveId !== null) {
      const preserved = currentMatches.findIndex((m) => m.id === prevActiveId);

      activeForeignIndex =
        preserved !== -1
          ? preserved
          : activeForeignIndex >= 0
            ? Math.min(activeForeignIndex, currentMatches.length - 1)
            : -1;
    } else if (activeForeignIndex >= currentMatches.length) {
      activeForeignIndex = currentMatches.length - 1;
    }

    syncHighlights();
    if (notify) onChange();
  };

  return {
    clear: () => {
      lastQuery = '';
      lastFailed = false;
      recompute(false);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const { source, unsubscribe } of sources.values()) {
        safeCall(() => unsubscribe?.(), undefined);
        safeCall(() => source.clearHighlights?.(), undefined);
      }
      sources.clear();
      hitsBySource.clear();
      currentMatches = EMPTY_FOREIGN_MATCHES;
      activeForeignIndex = -1;
    },
    matches: () => currentMatches,
    query: (query, options, failed) => {
      lastQuery = query;
      lastOptions = options;
      lastFailed = failed;
      recompute(false);
    },
    register: (source) => {
      if (destroyed) return () => {};
      if (sources.has(source.id)) {
        throw new Error(
          `Foreign search source "${source.id}" is already registered on this SearchController.`
        );
      }

      const order = nextOrder;

      nextOrder += 1;
      const unsubscribe = source.subscribe?.(() => {
        if (!destroyed && sources.has(source.id)) {
          recompute(true);
        }
      });

      sources.set(source.id, { order, source, unsubscribe });
      if (lastQuery && !lastFailed) {
        recompute(true);
      }

      let disposed = false;

      return () => {
        if (disposed) return;
        disposed = true;
        if (!sources.has(source.id)) return;
        sources.delete(source.id);
        hitsBySource.delete(source.id);
        safeCall(() => unsubscribe?.(), undefined);
        safeCall(() => source.clearHighlights?.(), undefined);
        if (!destroyed) {
          recompute(true);
        }
      };
    },
    reorder: () => {
      if (destroyed || currentMatches.length === 0 || sources.size < 2) return;
      recompute(false);
    },
    replace: (id, replacement) => {
      if (destroyed) return false;
      const match = currentMatches.find((entry) => entry.id === id);

      if (!match) return false;
      const entry = sources.get(match.sourceId);

      if (!entry?.source.replace) return false;

      const replaced = safeCall(
        () => entry.source.replace?.(match.matchId, replacement) ?? false,
        false
      );

      if (replaced) {
        recompute(true);
      }

      return replaced;
    },
    reveal: (id) => {
      if (destroyed) return false;
      const match = currentMatches.find((entry) => entry.id === id);

      if (!match) return false;
      const entry = sources.get(match.sourceId);

      if (!entry?.source.reveal) return false;

      const result = safeCall(
        () => entry.source.reveal?.(match.matchId),
        false
      );

      return result !== false;
    },
    setActiveForeignIndex: (index) => {
      const clamped = index >= 0 && index < currentMatches.length ? index : -1;

      if (clamped === activeForeignIndex) return;
      activeForeignIndex = clamped;
      syncHighlights();
    },
    state: () => ({
      activeForeignIndex,
      activeForeignMatch:
        activeForeignIndex >= 0
          ? (currentMatches[activeForeignIndex] ?? null)
          : null,
      matches: currentMatches,
    }),
  };
};

/**
 * Build a DOM-free `ForeignSearchSource` backed by an independent nested `Editor`
 * so a parent `SearchController` can query, subscribe to commits, reveal, and
 * replace single matches inside the nested editor.
 */
export const createNestedEditorSearchSource = (
  editor: Editor,
  options: Readonly<{
    anchorNodeKey?: NodeKey;
    id: string;
    onReveal?: (match: SearchMatch) => boolean | void;
  }>
): ForeignSearchSource => {
  let latestMatches = new Map<string, SearchMatch>();

  return {
    ...(options.anchorNodeKey !== undefined
      ? { anchorNodeKey: options.anchorNodeKey }
      : {}),
    clearHighlights: () => {
      latestMatches = new Map();
    },
    id: options.id,
    query: (query, searchOptions) => {
      const nextMap = new Map<string, SearchMatch>();
      const hits: ForeignSearchHit[] = [];

      if (!query) {
        latestMatches = nextMap;
        return hits;
      }

      let index = 0;

      for (const match of createSearchCursor(editor, query, {
        ...searchOptions,
        allRoots: true,
      })) {
        const matchId = `${match.root ?? 'main'}:${match.range.anchor.path.join('.')}:${match.range.anchor.offset}:${index}`;

        index += 1;
        nextMap.set(matchId, match);
        hits.push({
          from: match.range.anchor.offset,
          id: matchId,
          text: match.text,
          to: match.range.focus.offset,
        });
      }

      latestMatches = nextMap;
      return hits;
    },
    replace: (matchId, replacement) => {
      const match = latestMatches.get(matchId);

      if (!match) return false;
      const valueBefore = editor.read.value();

      editor.update((tx) => {
        tx.text.insert(replacement, { at: match.range });
      });

      return editor.read.value() !== valueBefore;
    },
    reveal: (matchId) => {
      const match = latestMatches.get(matchId);

      if (!match) return false;
      if (options.onReveal) {
        return options.onReveal(match) !== false;
      }
      editor.update((tx) => {
        tx.selection.set(match.range);
      });
      return true;
    },
    subscribe: (onInvalidate) => editor.subscribeCommit(() => onInvalidate()),
  };
};
