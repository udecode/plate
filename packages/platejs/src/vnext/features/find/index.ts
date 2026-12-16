import {
  definePlugin,
  type Path,
  type Point,
  type Range,
  type RootKey,
} from '../../core';
import { findTextMatches, replaceAllMatches } from '../../search';

/** Query matching options for literal, whole-word, or regular-expression search. */
export type FindOptions = Readonly<{
  caseSensitive?: boolean;
  query?: string;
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

/** Reactive scalar search status for `BaseFindPlugin`. */
export type FindPluginState = Readonly<{
  activeIndex: number;
  activeMatch: FindMatch | null;
  caseSensitive: boolean;
  count: number;
  error: Error | null;
  query: string;
  regexp: boolean;
  version: number;
  wholeWord: boolean;
}>;

export interface BaseFindPluginOptions extends FindOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const DEFAULT_FIND_OPTIONS: BaseFindPluginOptions = {
  caseSensitive: false,
  query: '',
  regexp: false,
  wholeWord: false,
};

function comparePaths(a: Path, b: Path): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function comparePoints(
  a: Pick<Point, 'offset' | 'path'>,
  b: Pick<Point, 'offset' | 'path'>
): number {
  const p = comparePaths(a.path, b.path);
  return p !== 0 ? p : a.offset - b.offset;
}

function toCorePoint(
  point: Readonly<{ offset: number; path: Path; root?: RootKey }>
): Point {
  return typeof point.root === 'string'
    ? { offset: point.offset, path: point.path, root: point.root }
    : { offset: point.offset, path: point.path };
}

function computeMatches(
  nodes: ReadonlyArray<import('../../core').Descendant>,
  query: string,
  options: FindOptions
): { readonly error: Error | null; readonly matches: readonly FindMatch[] } {
  if (!query) return { error: null, matches: [] };
  try {
    const raw = findTextMatches(nodes, query, {
      caseSensitive: options.caseSensitive,
      regexp: options.regexp,
      wholeWord: options.wholeWord,
    });
    return {
      error: null,
      matches: Object.freeze(
        raw.map((m, idx) =>
          Object.freeze({
            id: `find:${idx}`,
            range: Object.freeze({ anchor: m.anchor, focus: m.focus }),
          })
        )
      ),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      matches: [],
    };
  }
}

export const BaseFindPlugin = definePlugin({
  api: ({ editor, state }) => {
    const readMatches = (): readonly FindMatch[] => {
      const query = state.get('query');
      if (!query) return [];
      return computeMatches(editor.read.children(), query, {
        caseSensitive: state.get('caseSensitive'),
        regexp: state.get('regexp'),
        wholeWord: state.get('wholeWord'),
      }).matches;
    };

    const syncMatchSelection = (
      matches: readonly FindMatch[],
      nextIndex: number
    ) => {
      const bounded =
        matches.length === 0
          ? -1
          : ((nextIndex % matches.length) + matches.length) % matches.length;
      state.set('activeIndex', bounded);
      state.set('activeMatch', bounded >= 0 ? matches[bounded] : null);
      state.set('count', matches.length);
    };

    return {
      find: (query: string, opts?: FindOptions) =>
        findTextMatches(editor.read.children(), query, {
          caseSensitive: opts?.caseSensitive,
          regexp: opts?.regexp,
          wholeWord: opts?.wholeWord,
        }),
      getQuery: (): string => state.get('query'),
      matchAt: (
        point: Readonly<{ offset: number; path: Path; root?: RootKey }>
      ): FindMatchLocation | null => {
        const list = readMatches();
        for (let i = 0; i < list.length; i += 1) {
          const match = list[i];
          if (
            comparePoints(point, match.range.anchor) >= 0 &&
            comparePoints(point, match.range.focus) <= 0
          ) {
            return { index: i, match };
          }
        }
        return null;
      },
      matches: (
        _options?: Readonly<{ root?: RootKey }>
      ): readonly FindMatch[] => readMatches(),
      move: (delta: -1 | 1): void => {
        const list = readMatches();
        if (list.length === 0) {
          syncMatchSelection(list, -1);
          return;
        }
        const cur = state.get('activeIndex');
        const next = cur < 0 ? (delta > 0 ? 0 : list.length - 1) : cur + delta;
        syncMatchSelection(list, next);
      },
      search: (query: string, options?: FindOptions): void => {
        const caseSensitive = Boolean(options?.caseSensitive);
        const regexp = Boolean(options?.regexp);
        const wholeWord = Boolean(options?.wholeWord);
        const { error, matches } = computeMatches(
          editor.read.children(),
          query,
          {
            caseSensitive,
            regexp,
            wholeWord,
          }
        );
        state.set('query', query);
        state.set('caseSensitive', caseSensitive);
        state.set('regexp', regexp);
        state.set('wholeWord', wholeWord);
        state.set('error', error);
        state.set('version', state.get('version') + 1);
        syncMatchSelection(matches, matches.length > 0 ? 0 : -1);
      },
      setActiveIndex: (index: number): boolean => {
        const list = readMatches();
        if (!Number.isInteger(index) || index < 0 || index >= list.length) {
          return false;
        }
        syncMatchSelection(list, index);
        return true;
      },
    };
  },
  commands: ({ editor, state }) => ({
    replace: (replacement: string, _options?: FindReplaceOptions): boolean => {
      const match = state.get('activeMatch');
      if (!match) return false;
      const len = match.range.focus.offset - match.range.anchor.offset;
      const commit = editor.tx(
        (tx) => {
          if (len > 0) {
            tx.deleteText(
              match.range.anchor.path,
              match.range.anchor.offset,
              len
            );
          }
          if (replacement.length > 0) {
            tx.insertText(
              match.range.anchor.path,
              match.range.anchor.offset,
              replacement
            );
          }
        },
        { merge: false, origin: 'find:replace' }
      );
      if (!commit) return false;
      state.set('version', state.get('version') + 1);
      return true;
    },
    replaceAll: (
      replacement: string,
      _options?: FindReplaceOptions
    ): number => {
      const query = state.get('query');
      if (!query) return 0;
      const replaced = replaceAllMatches(editor, query, replacement, {
        caseSensitive: state.get('caseSensitive'),
        regexp: state.get('regexp'),
        wholeWord: state.get('wholeWord'),
      });
      state.set('version', state.get('version') + 1);
      state.set('activeIndex', -1);
      state.set('activeMatch', null);
      state.set('count', 0);
      return replaced;
    },
    select: (): boolean => {
      const match = state.get('activeMatch');
      if (!match) return false;
      editor.tx((tx) => {
        tx.setSelection({
          anchor: toCorePoint(match.range.anchor),
          focus: toCorePoint(match.range.focus),
          kind: 'text',
        });
      });
      return true;
    },
    setQuery: (query: string): void => {
      state.set('query', query);
    },
  }),
  key: 'find',
  options: DEFAULT_FIND_OPTIONS,
  stateFields: (): FindPluginState => ({
    activeIndex: -1,
    activeMatch: null,
    caseSensitive: false,
    count: 0,
    error: null,
    query: '',
    regexp: false,
    version: 0,
    wholeWord: false,
  }),
});
