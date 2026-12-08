import {
  definePlugin,
  type Point,
  type Range,
  type RootKey,
  txSelection,
} from '../../../core';
import { txStored } from '../../../facade';
import { createSearchController } from '../../../search';

/** Query matching options for literal, whole-word, or regular-expression search. */
export type FindOptions = Readonly<{
  caseSensitive?: boolean;
  regexp?: boolean;
  wholeWord?: boolean;
}>;

/** Replacement options for case preservation and regex capture-group expansion. */
export type FindReplaceOptions = Readonly<{
  expandCaptures?: boolean;
  preserveCase?: boolean;
}>;

/** A single search match with an opaque non-renumbering ID and its document range. */
export type FindMatch = Readonly<{
  id: string;
  range: Range;
}>;

/** Match and its global reading-order index returned by point lookup. */
export type FindMatchLocation = Readonly<{
  index: number;
  match: FindMatch;
}>;

/** Reactive scalar search status; per-root match lists stay private inside `createSearchController`. */
export type FindPluginState = Readonly<{
  /** Zero-based index of the active match across all roots, or -1 when none is active. */
  activeIndex: number;
  /** Whether the active search matches exact letter casing. */
  caseSensitive: boolean;
  /** Last search error (such as an invalid regular expression), or null. */
  error: Error | null;
  /** Current search query string. */
  query: string;
  /** Whether the active search compiles the query as a regular expression. */
  regexp: boolean;
  /** Increments whenever the match list or any match range changes. */
  version: number;
  /** Whether the active search requires Unicode word boundaries. */
  wholeWord: boolean;
}>;

const initialState: FindPluginState = {
  activeIndex: -1,
  caseSensitive: false,
  error: null,
  query: '',
  regexp: false,
  version: 0,
  wholeWord: false,
};

/** Document-wide search and replacement across every root without polluting document history on search. */
export const BaseFindPlugin = definePlugin('find', {
  initialState,
}).extend(({ editor, store }) => {
  const controller = createSearchController(editor, { commitMode: 'manual' });

  const syncStoreScalars = () => {
    const snap = controller.snapshot();
    const current = store.get();

    if (
      current.activeIndex !== snap.activeIndex ||
      current.caseSensitive !== snap.caseSensitive ||
      current.error !== snap.error ||
      current.query !== snap.query ||
      current.regexp !== snap.regexp ||
      current.version !== snap.version ||
      current.wholeWord !== snap.wholeWord
    ) {
      store.set({
        activeIndex: snap.activeIndex,
        caseSensitive: snap.caseSensitive,
        error: snap.error,
        query: snap.query,
        regexp: snap.regexp,
        version: snap.version,
        wholeWord: snap.wholeWord,
      });
    }
  };

  const stopSubscribe = controller.subscribe(syncStoreScalars);

  return {
    activate: ({ onCleanup }) => {
      onCleanup(() => {
        stopSubscribe();
        controller.destroy();
      });
    },
    api: () => ({
      /**
       * Apply a text query across every document root; an empty query clears results.
       * Omitted option fields default to `false`.
       */
      search: (query: string, options?: FindOptions) => {
        controller.search(query, options);
        syncStoreScalars();
      },
      /** Move through current matches in reading order, wrapping at either end. */
      move: (delta: -1 | 1) => {
        controller.move(delta);
        syncStoreScalars();
      },
      /**
       * Set the active match by zero-based global reading-order index.
       * Returns false without changing state when out of range or non-integer.
       */
      setActiveIndex: (index: number): boolean => {
        const moved = controller.setActiveIndex(index);

        if (moved) syncStoreScalars();

        return moved;
      },
      /**
       * Return current search matches in document reading order (or for one `root`).
       * Lazily materialized and frozen until `version` increments.
       */
      matches: (options?: Readonly<{ root?: RootKey }>): readonly FindMatch[] =>
        controller.matches(options),
      /**
       * Find the match containing `point` (inclusive of range endpoints) along with
       * its global reading-order index, or null when no match covers `point`.
       */
      matchAt: (point: Point): FindMatchLocation | null =>
        controller.matchAt(point),
    }),
    selectors: {
      activeMatch: (state): FindMatch | null => {
        void state.version;
        void state.activeIndex;

        return controller.snapshot().activeMatch;
      },
      count: (state): number => {
        void state.version;

        return controller.snapshot().count;
      },
    },
    update: ({ editor: view, tx }) => ({
      /**
       * Select the current result in its document root from any view; returns
       * false without an active match. Focus remains owned by the caller's view.
       */
      select: txSelection(() => controller.selectInTx(view, tx)),
      /**
       * Replace the active match with `replacement` text as its own undo step
       * (when no history tag is already set) and advance past the replaced range.
       */
      replace: txStored(
        (replacement: string, options?: FindReplaceOptions): boolean =>
          controller.replaceInTx(view, tx, replacement, options)
      ),
      /**
       * Replace every writable, content-only match in the current query with
       * `replacement` text in reverse document order per root as one undo step.
       */
      replaceAll: txStored(
        (replacement: string, options?: FindReplaceOptions): number =>
          controller.replaceAllInTx(view, tx, replacement, options)
      ),
    }),
    decorate: {
      static: false,
      observe: ({ editor: view, refresh }) =>
        controller.observeDecorations(view, refresh),
      read: ({ editor: view, entry }) =>
        controller.readDecorations(view, entry),
    },
    on: {
      commit: ({ commit }) => {
        controller.handleCommit(commit);
        syncStoreScalars();
      },
    },
  };
});
