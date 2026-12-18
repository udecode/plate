import {
  definePlugin,
  type Point,
  type Range,
  type RootKey,
  SelectionApi,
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

  type MatchVisibility =
    | Readonly<{ kind: 'hidden' }>
    | Readonly<{ kind: 'unmeasured' }>
    | Readonly<{ kind: 'visible'; rect: DOMRect }>;

  const getLaidOutDom = (view: typeof editor) => {
    const { dom } = view.api;
    const editable = dom?.editable?.() ?? null;

    if (
      !dom ||
      !editable ||
      typeof editable.getBoundingClientRect !== 'function'
    ) {
      return null;
    }

    const editableRect = editable.getBoundingClientRect();

    return editableRect.height > 0 ? { dom, editable, editableRect } : null;
  };

  const readMatchVisibility = (
    view: typeof editor,
    dom: typeof editor.api.dom,
    match: FindMatch,
    options?: Readonly<{ allowClosedDetails?: boolean }>
  ): MatchVisibility => {
    const domRange = dom.resolveDOMRange(match.range);

    if (domRange) {
      if (typeof domRange.getBoundingClientRect !== 'function') {
        return { kind: 'unmeasured' };
      }
      const rect = domRange.getBoundingClientRect();

      if (rect.height > 0) return { kind: 'visible', rect };

      if (options?.allowClosedDetails) {
        const container =
          domRange.startContainer.nodeType === 1
            ? (domRange.startContainer as Element)
            : domRange.startContainer.parentElement;

        if (container?.closest('details:not([open])')) {
          return { kind: 'unmeasured' };
        }
      }

      return { kind: 'hidden' };
    }

    // An unmounted match inside a visibly mounted block host (such as a Mermaid
    // diagram in preview mode) is hidden; an unmounted block host is virtualized.
    const topIndex = match.range.anchor.path[0];
    const matchRoot = SelectionApi.root(match.range);
    const topNode =
      topIndex === undefined
        ? null
        : matchRoot === view.read.view.root()
          ? (view.read.nodes.get([topIndex])?.[0] ?? null)
          : ((matchRoot === undefined
              ? editor.read.children()
              : view.read.root(matchRoot))[topIndex] ?? null);
    const host = topNode ? dom.resolveDOMNode(topNode) : null;

    if (
      host &&
      typeof host.getBoundingClientRect === 'function' &&
      host.getBoundingClientRect().height > 0
    ) {
      return { kind: 'hidden' };
    }

    return { kind: 'unmeasured' };
  };

  const selectFirstVisibleMatchBelowViewportTop = (view: typeof editor) => {
    const laidOut = getLaidOutDom(view);

    if (!laidOut) return;
    const matches = controller.matches();
    const count = matches.length;

    if (count === 0) return;

    const { dom, editable, editableRect } = laidOut;
    const visibleTop =
      dom.visibleRect(editable)?.top ?? Math.max(0, editableRect.top);
    const firstShown = (
      start: number,
      end: number
    ): readonly [number, MatchVisibility] => {
      for (let index = start; index < end; index += 1) {
        const vis = readMatchVisibility(view, dom, matches[index]);

        if (vis.kind !== 'hidden') return [index, vis];
      }

      return [end, { kind: 'hidden' }];
    };

    // A hidden match (such as a diagram's hidden source) has a zero-height box
    // out of visual order, so scan past hidden entries before bisecting.
    let low = 0;
    let high = count;

    while (low < high) {
      const mid = (low + high) >>> 1;
      const [probe, vis] = firstShown(mid, high);

      if (vis.kind === 'unmeasured') {
        const [first] = firstShown(0, count);

        if (first < count && first !== controller.snapshot().activeIndex) {
          controller.setActiveIndex(first);
        }

        return;
      }
      if (vis.kind === 'hidden' || vis.rect.bottom > visibleTop) {
        high = mid;
      } else {
        low = probe + 1;
      }
    }

    let [target] = firstShown(low, count);

    if (target >= count) {
      [target] = firstShown(0, count);
    }
    if (target < count && target !== controller.snapshot().activeIndex) {
      controller.setActiveIndex(target);
    }
  };

  const skipHiddenMatchInDirection = (view: typeof editor, delta: -1 | 1) => {
    const laidOut = getLaidOutDom(view);

    if (!laidOut) return;
    const matches = controller.matches();
    const count = matches.length;
    const startIndex = controller.snapshot().activeIndex;

    if (count <= 1 || startIndex < 0 || startIndex >= count) return;
    if (
      readMatchVisibility(view, laidOut.dom, matches[startIndex], {
        allowClosedDetails: true,
      }).kind !== 'hidden'
    ) {
      return;
    }

    for (let step = 1; step < count; step += 1) {
      const candidate = (startIndex + step * delta + count) % count;

      if (
        readMatchVisibility(view, laidOut.dom, matches[candidate], {
          allowClosedDetails: true,
        }).kind !== 'hidden'
      ) {
        controller.setActiveIndex(candidate);

        return;
      }
    }
  };

  return {
    activate: ({ onCleanup }) => {
      onCleanup(() => {
        stopSubscribe();
        controller.destroy();
      });
    },
    api: ({ editor: view }) => ({
      /**
       * Apply a text query across every document root; an empty query clears results.
       * Omitted option fields default to `false`.
       */
      search: (query: string, options?: FindOptions) => {
        controller.search(query, options);
        selectFirstVisibleMatchBelowViewportTop(view);
        syncStoreScalars();
      },
      /** Move through current matches in reading order, wrapping at either end. */
      move: (delta: -1 | 1) => {
        controller.move(delta);
        skipHiddenMatchInDirection(view, delta);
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
    update: ({ editor: view }) => ({
      /**
       * Select the current result in its document root from any view; returns
       * false without an active match. Focus remains owned by the caller's view.
       */
      select: txSelection(() => controller.select({ view })),
      /**
       * Replace the active match with `replacement` text as its own undo step
       * (when no history tag is already set) and advance past the replaced range.
       */
      replace: txStored(
        (replacement: string, options?: FindReplaceOptions): boolean =>
          controller.replace(replacement, { ...options, view })
      ),
      /**
       * Replace every writable, content-only match in the current query with
       * `replacement` text in reverse document order per root as one undo step.
       */
      replaceAll: txStored(
        (replacement: string, options?: FindReplaceOptions): number =>
          controller.replaceAll(replacement, { ...options, view })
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
