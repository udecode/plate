import React from 'react';

import {
  type AnyEditor,
  createEditorSelectorStore,
  type Descendant,
  ElementApi,
  NodeApi,
  normalizeSelectorDependencies,
  type Path,
  RangeApi,
  selectorDependenciesSubscriptionKey,
} from '../../facade';
import { usePlateScope } from '../internal/plate-context';
import { useIsomorphicLayoutEffect } from '../internal/react-helpers';

/** Character and word counts for a document or text selection. */
export type DocumentTextStats = Readonly<{
  /** Total Unicode code-point count excluding line breaks (`\r`, `\n`). */
  characters: number;
  /** Unicode code-point count excluding whitespace characters. */
  charactersExcludingSpaces: number;
  /** Word count (CJK Han/Kana count individually; Latin/numeric runs keep internal apostrophes and hyphens). */
  words: number;
}>;

/** Live incremental statistics for a Plate editor document. */
export type DocumentStats = DocumentTextStats &
  Readonly<{
    /** Estimated reading time in whole minutes (`0` when `words === 0`, otherwise at least `1`). */
    readingMinutes: number;
    /** Statistics for the active expanded selection when `includeSelection` is `true`; otherwise `null`. */
    selection: DocumentTextStats | null;
  }>;

/** Options for `useDocumentStats`. */
export type UseDocumentStatsOptions = Readonly<{
  /** Explicit editor instance to observe instead of the enclosing `<EditorRoot>` context. */
  editor?: AnyEditor;
  /** Also compute `selection` stats when the selection is expanded. Defaults to `false`. */
  includeSelection?: boolean;
  /** Reading speed in words per minute used for `readingMinutes`. Defaults to `200`. */
  wordsPerMinute?: number;
}>;

const DEFAULT_WORDS_PER_MINUTE = 200;
const MISSING_EDITOR_ERROR =
  'useDocumentStats() requires an active Plate editor.';
const DOCUMENT_DEPS = ['document'] as const;
const DOCUMENT_AND_SELECTION_DEPS = ['document', 'selection'] as const;
const WHITESPACE_CHAR_RE = /\s/u;

// Match Google Docs/Word word boundaries: count each Han/Hiragana/Katakana
// character as one word; keep Latin/Cyrillic/Hangul/numeric runs grouped with
// internal apostrophes, hyphens, and decimal/thousands separators.
const CJK_CHAR_PATTERN = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]`;
const NON_CJK_WORD_CHAR = String.raw`(?:(?!${CJK_CHAR_PATTERN})[\p{L}\p{N}\p{M}])`;
const WORD_TOKEN_RE = new RegExp(
  `${CJK_CHAR_PATTERN}|${NON_CJK_WORD_CHAR}+(?:(?:['’\\-‐‑]${NON_CJK_WORD_CHAR}+)|(?:[.,]\\p{N}+))*`,
  'gu'
);

const ZERO_TEXT_STATS: DocumentTextStats = Object.freeze({
  characters: 0,
  charactersExcludingSpaces: 0,
  words: 0,
});

const countTextStats = (text: string): DocumentTextStats => {
  if (!text) return ZERO_TEXT_STATS;

  let characters = 0;
  let charactersExcludingSpaces = 0;

  for (const ch of text) {
    if (ch === '\r' || ch === '\n') continue;
    characters += 1;
    if (!WHITESPACE_CHAR_RE.test(ch)) charactersExcludingSpaces += 1;
  }

  return Object.freeze({
    characters,
    charactersExcludingSpaces,
    words: text.match(WORD_TOKEN_RE)?.length ?? 0,
  });
};

type EditorStatsTracker = {
  blockCache: WeakMap<object, DocumentTextStats>;
  lastChildren: readonly Descendant[] | null;
  lastVersion: number | null;
  totals: DocumentTextStats;
};

const EDITOR_STATS_TRACKERS = new WeakMap<object, EditorStatsTracker>();

const getEditorStatsTracker = (editor: AnyEditor): EditorStatsTracker => {
  let tracker = EDITOR_STATS_TRACKERS.get(editor);

  if (!tracker) {
    tracker = {
      blockCache: new WeakMap(),
      lastChildren: null,
      lastVersion: null,
      totals: ZERO_TEXT_STATS,
    };
    EDITOR_STATS_TRACKERS.set(editor, tracker);
  }

  return tracker;
};

const readNodeTextStats = (
  node: Descendant,
  isInline: (element: Descendant) => boolean,
  cache: WeakMap<object, DocumentTextStats>
): DocumentTextStats => {
  const cached = cache.get(node);

  if (cached) return cached;

  let stats: DocumentTextStats;

  if (!ElementApi.isElement(node)) {
    stats = countTextStats(node.text);
  } else if (
    node.children.some(
      (child) => ElementApi.isElement(child) && !isInline(child)
    )
  ) {
    let characters = 0;
    let charactersExcludingSpaces = 0;
    let words = 0;

    for (const child of node.children) {
      const childStats = readNodeTextStats(child, isInline, cache);

      characters += childStats.characters;
      charactersExcludingSpaces += childStats.charactersExcludingSpaces;
      words += childStats.words;
    }

    stats = Object.freeze({
      characters,
      charactersExcludingSpaces,
      words,
    });
  } else {
    stats = countTextStats(NodeApi.string(node));
  }

  cache.set(node, stats);

  return stats;
};

const readIncrementalDocumentTotals = (
  editor: AnyEditor
): DocumentTextStats => {
  const tracker = getEditorStatsTracker(editor);
  const nextChildren = editor.read.children();
  const commit = editor.read.lastCommit();
  const nextVersion = commit?.version ?? 0;

  if (
    tracker.lastChildren === nextChildren &&
    tracker.lastVersion === nextVersion
  ) {
    return tracker.totals;
  }

  const isInline = (node: Descendant) => editor.read.schema.isInline(node);
  const rawRoot = editor.read((state) => state.view.root());
  const root = rawRoot && rawRoot !== 'main' ? rawRoot : undefined;

  if (
    tracker.lastChildren !== null &&
    commit !== null &&
    commit.previousVersion === tracker.lastVersion &&
    commit.version === nextVersion &&
    commit.changed.has('document', root) &&
    !commit.changed.has('structure', root) &&
    tracker.lastChildren.length === nextChildren.length
  ) {
    const ranges = commit.changed.topLevelRanges(root);

    if (ranges.length > 0) {
      let { characters, charactersExcludingSpaces, words } = tracker.totals;
      const prevChildren = tracker.lastChildren;
      const maxIndex = nextChildren.length - 1;

      for (const [rawStart, rawEnd] of ranges) {
        const start = Math.max(0, rawStart);
        const end = Math.min(maxIndex, rawEnd);

        for (let index = start; index <= end; index += 1) {
          const prevNode = prevChildren[index];
          const nextNode = nextChildren[index];

          if (!prevNode || !nextNode || prevNode === nextNode) continue;

          const prevStats = readNodeTextStats(
            prevNode,
            isInline,
            tracker.blockCache
          );
          const nextStats = readNodeTextStats(
            nextNode,
            isInline,
            tracker.blockCache
          );

          characters += nextStats.characters - prevStats.characters;
          charactersExcludingSpaces +=
            nextStats.charactersExcludingSpaces -
            prevStats.charactersExcludingSpaces;
          words += nextStats.words - prevStats.words;
        }
      }

      tracker.totals = Object.freeze({
        characters,
        charactersExcludingSpaces,
        words,
      });
      tracker.lastChildren = nextChildren;
      tracker.lastVersion = nextVersion;

      return tracker.totals;
    }
  }

  let characters = 0;
  let charactersExcludingSpaces = 0;
  let words = 0;

  for (const child of nextChildren) {
    const childStats = readNodeTextStats(child, isInline, tracker.blockCache);

    characters += childStats.characters;
    charactersExcludingSpaces += childStats.charactersExcludingSpaces;
    words += childStats.words;
  }

  tracker.totals = Object.freeze({
    characters,
    charactersExcludingSpaces,
    words,
  });
  tracker.lastChildren = nextChildren;
  tracker.lastVersion = nextVersion;

  return tracker.totals;
};

const readSelectionTextStats = (editor: AnyEditor): DocumentTextStats | null =>
  editor.read((state) => {
    const readLowestBlockStrings = (at: Path) =>
      state.nodes
        .blocks({ at, mode: 'lowest' })
        .map(([, path]) => state.text.string(path));

    let parts: string[] | null = null;
    const selectedNodes = state.selection.nodes();

    if (selectedNodes.length > 0) {
      parts = selectedNodes.flatMap(([, path]) => {
        const inner = readLowestBlockStrings(path);

        return inner.length > 0 ? inner : [state.text.string(path)];
      });
    } else {
      const selection = state.selection();

      if (selection && state.selection.isExpanded()) {
        const ranges = state.selection.ranges();

        parts = (ranges.length > 0 ? ranges : [selection]).flatMap((range) =>
          state.nodes
            .blocks({ at: range, mode: 'lowest' })
            .flatMap(([, path]) => {
              const blockRange = state.ranges.get(path);
              const clipped = blockRange
                ? RangeApi.intersection(range, blockRange)
                : null;

              return clipped ? [state.text.string(clipped)] : [];
            })
        );
      }
    }

    if (parts === null) return null;

    let characters = 0;
    let charactersExcludingSpaces = 0;
    let words = 0;

    for (const part of parts) {
      const stats = countTextStats(part);

      characters += stats.characters;
      charactersExcludingSpaces += stats.charactersExcludingSpaces;
      words += stats.words;
    }

    return Object.freeze({
      characters,
      charactersExcludingSpaces,
      words,
    });
  });

const areTextStatsEqual = (
  a: DocumentTextStats | null,
  b: DocumentTextStats | null
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;

  return (
    a.words === b.words &&
    a.characters === b.characters &&
    a.charactersExcludingSpaces === b.charactersExcludingSpaces
  );
};

const areDocumentStatsEqual = (a: DocumentStats, b: DocumentStats): boolean =>
  a.words === b.words &&
  a.characters === b.characters &&
  a.charactersExcludingSpaces === b.charactersExcludingSpaces &&
  a.readingMinutes === b.readingMinutes &&
  areTextStatsEqual(a.selection, b.selection);

/**
 * Subscribe to incremental document word, character, and reading-time
 * statistics on the active or explicit Plate editor.
 *
 * Unchanged blocks are memoized by node identity and in-place text edits
 * update totals using `commit.changed.topLevelRanges()`, avoiding per-keystroke
 * full-document string walks.
 */
export function useDocumentStats(
  options?: UseDocumentStatsOptions
): DocumentStats {
  const explicitEditor = options?.editor;
  const hasExplicitEditor = explicitEditor !== undefined;
  const includeSelection = options?.includeSelection ?? false;
  const wordsPerMinute =
    typeof options?.wordsPerMinute === 'number' &&
    Number.isFinite(options.wordsPerMinute) &&
    options.wordsPerMinute > 0
      ? options.wordsPerMinute
      : DEFAULT_WORDS_PER_MINUTE;

  const normalizedDeps = normalizeSelectorDependencies(
    includeSelection ? DOCUMENT_AND_SELECTION_DEPS : DOCUMENT_DEPS
  );
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);
  const scope = usePlateScope(hasExplicitEditor);
  const [store] = React.useState(() =>
    createEditorSelectorStore<DocumentStats>(normalizedDeps)
  );

  const selector = (current: AnyEditor): DocumentStats => {
    const totals = readIncrementalDocumentTotals(current);
    const selection = includeSelection ? readSelectionTextStats(current) : null;

    return Object.freeze({
      ...totals,
      readingMinutes:
        totals.words === 0
          ? 0
          : Math.max(1, Math.ceil(totals.words / wordsPerMinute)),
      selection,
    });
  };

  const read = (editor: AnyEditor | undefined) =>
    store.read(
      editor,
      selector,
      areDocumentStatsEqual,
      normalizedDeps,
      MISSING_EDITOR_ERROR
    );

  const subscribe = React.useCallback(
    (listener: () => void) =>
      store.subscribe(listener, normalizedDeps, {
        hasExplicitEditor,
        resolve: () =>
          hasExplicitEditor ? explicitEditor : scope.getSnapshot()?.editor,
        subscribeTarget: hasExplicitEditor ? undefined : scope.subscribe,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes wantsCommits + viewSub; store.commit updates committedDeps in layout effect
    [explicitEditor, hasExplicitEditor, scope, store, subscriptionKey]
  );

  const value = React.useSyncExternalStore(
    subscribe,
    () =>
      read(hasExplicitEditor ? explicitEditor : scope.getSnapshot()?.editor),
    () =>
      read(
        hasExplicitEditor ? explicitEditor : scope.getServerSnapshot()?.editor
      )
  );
  const renderedRevision = store.getRevision();

  useIsomorphicLayoutEffect(() => {
    store.commit(
      hasExplicitEditor ? explicitEditor : scope.getSnapshot()?.editor,
      selector,
      areDocumentStatsEqual,
      value,
      renderedRevision,
      normalizedDeps
    );
  });

  return value;
}
