import {
  type DecorationEntry,
  deleteRange,
  type Editor,
  insertText,
  point,
  type Point,
  type Reader,
  runsIn,
  select,
  span,
  stateOf,
  type Transaction,
  visitBlocks,
} from '../core';
import { assertSafeSearchRegex, expandSearchReplacement } from './text';

export {
  applyPreserveCase,
  assertSafeSearchRegex,
  expandSearchReplacement,
} from './text';

/** Text match result pairing anchor and focus points with the matched string. */
export interface SearchMatch {
  readonly anchor: Point;
  readonly focus: Point;
  readonly groups?: ReadonlyArray<string | undefined>;
  readonly namedGroups?: Readonly<Record<string, string | undefined>>;
  readonly text: string;
}

/** Options controlling case sensitivity, whole-word, regex, root, and match limits. */
export interface SearchOptions {
  readonly caseSensitive?: boolean;
  readonly expandCaptures?: boolean;
  readonly maxMatches?: number;
  readonly preserveCase?: boolean;
  readonly regexp?: boolean;
  readonly root?: string;
  readonly wholeWord?: boolean;
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return (
    (before === '' || !WORD_CHAR_RE.test(before)) &&
    (after === '' || !WORD_CHAR_RE.test(after))
  );
}

const toSearchLower = (text: string): string => {
  const normalized = text.replaceAll('\u0130', 'i');
  const lower = normalized.toLowerCase();
  if (lower.length === text.length) return lower;
  return Array.from(normalized, (char) => {
    const lowerChar = char.toLowerCase();
    return lowerChar.length === char.length ? lowerChar : char;
  }).join('');
};

/** Finds all text matches for a query across an editor or state. */
export function findTextMatches(
  reader: Reader,
  query: string,
  options: SearchOptions = {}
): SearchMatch[] {
  if (!query) return [];
  const maxMatches = options.maxMatches ?? 500;
  const wholeWord = options.wholeWord === true;
  let compiledRegex: RegExp | null = null;
  if (options.regexp) {
    assertSafeSearchRegex(query);
    compiledRegex = new RegExp(query, options.caseSensitive ? 'gu' : 'giu');
  }
  const needle = options.caseSensitive ? query : toSearchLower(query);
  const state = stateOf(reader);
  const matches: SearchMatch[] = [];

  visitBlocks(state, options.root, (block) => {
    for (const run of runsIn(
      state.doc,
      span(block.start, block.end, block.root)
    )) {
      if (matches.length >= maxMatches) break;
      const { from: runStart, text } = run;
      if (compiledRegex) {
        compiledRegex.lastIndex = 0;
        while (matches.length < maxMatches) {
          const m = compiledRegex.exec(text);
          if (!m) break;
          const startOff = m.index;
          const endOff = startOff + m[0].length;
          if (
            endOff > startOff &&
            (!wholeWord || isWordBoundary(text, startOff, endOff))
          ) {
            matches.push({
              anchor: point(runStart + startOff, block.root, 1),
              focus: point(runStart + endOff, block.root, -1),
              ...(m.length > 1 ? { groups: m.slice(1) } : {}),
              ...(m.groups ? { namedGroups: m.groups } : {}),
              text: m[0],
            });
          }
          if (m[0].length === 0) {
            compiledRegex.lastIndex += 1;
            if (compiledRegex.lastIndex > text.length) break;
          }
        }
      } else {
        const haystack = options.caseSensitive ? text : toSearchLower(text);
        let offset = 0;
        while (matches.length < maxMatches) {
          const idx = haystack.indexOf(needle, offset);
          if (idx === -1) break;
          const endOff = idx + needle.length;
          if (!wholeWord || isWordBoundary(text, idx, endOff)) {
            matches.push({
              anchor: point(runStart + idx, block.root, 1),
              focus: point(runStart + endOff, block.root, -1),
              text: text.slice(idx, endOff),
            });
          }
          offset = idx + Math.max(1, needle.length);
        }
      }
    }
    return matches.length < maxMatches;
  });

  return matches;
}

/** Replaces every matching text occurrence in an editor and returns the replacement count. */
export function replaceAllMatches(
  editor: Editor,
  query: string,
  replacement: string,
  options: SearchOptions = {},
  activeTx?: Transaction
): number {
  const matches = findTextMatches(activeTx ?? editor, query, options);
  if (matches.length === 0) return 0;

  const edits: Array<{
    readonly match: SearchMatch;
    readonly text: string;
  }> = [];
  for (const m of matches) {
    const nextText = expandSearchReplacement(m, replacement, options);
    if (nextText === m.text) continue;
    edits.push({ match: m, text: nextText });
  }
  if (edits.length === 0) return 0;

  const applyReplacements = (tx: Transaction) => {
    for (let i = edits.length - 1; i >= 0; i -= 1) {
      const item = edits[i];
      if (!item) continue;
      const target = { anchor: item.match.anchor, focus: item.match.focus };
      if (item.text.length > 0) {
        insertText(tx, item.text, target);
      } else {
        deleteRange(tx, target);
      }
    }
  };
  if (activeTx) {
    applyReplacements(activeTx);
    return edits.length;
  }
  const receipt = editor.update(applyReplacements, { merge: false });
  return receipt ? edits.length : 0;
}

/** Immutable search query bundled with its matching options. */
export interface CompiledSearchQuery {
  readonly options: SearchOptions;
  readonly query: string;
}

/** Compiles a query string and options into a reusable `CompiledSearchQuery`. */
export function compileSearchQuery(
  query: string,
  options: SearchOptions = {}
): CompiledSearchQuery {
  return Object.freeze({ options: { ...options }, query });
}

/** Matches a plain or compiled search query against an editor or state. */
export function matchNodes(
  reader: Reader,
  query: CompiledSearchQuery | string,
  options?: SearchOptions
): readonly SearchMatch[] {
  const q = typeof query === 'string' ? query : query.query;
  const opts = typeof query === 'string' ? options : query.options;
  return findTextMatches(reader, q, opts);
}

/** Creates a stateful cursor for stepping forward and backward through search matches. */
export function createSearchCursor(
  reader: Reader,
  query: CompiledSearchQuery | string,
  options?: SearchOptions
) {
  const matches = matchNodes(reader, query, options);
  let index = -1;
  return {
    current: (): SearchMatch | null =>
      index >= 0 && index < matches.length ? (matches[index] ?? null) : null,
    matches: () => matches,
    next: (): SearchMatch | null => {
      if (matches.length === 0) return null;
      index = (index + 1) % matches.length;
      return matches[index] ?? null;
    },
    previous: (): SearchMatch | null => {
      if (matches.length === 0) return null;
      index = index <= 0 ? matches.length - 1 : index - 1;
      return matches[index] ?? null;
    },
  };
}

/** Moves the editor selection to reveal a specific search match. */
export function revealSearchMatch(editor: Editor, match: SearchMatch): void {
  editor.update(
    (tx) => {
      select(tx, { anchor: match.anchor, focus: match.focus });
    },
    { merge: false, save: false }
  );
}

/** Creates a reactive search controller tracking query, matches, and active index. */
export function createSearchController(editor: Editor) {
  let query = '';
  let options: SearchOptions = {};
  let matches: readonly SearchMatch[] = [];
  let activeIndex = -1;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  const recompute = () => {
    matches = query ? findTextMatches(editor, query, options) : [];
    if (matches.length === 0) activeIndex = -1;
    else if (activeIndex < 0 || activeIndex >= matches.length) activeIndex = 0;
    notify();
  };
  return {
    clear: () => {
      query = '';
      matches = [];
      activeIndex = -1;
      notify();
    },
    getSnapshot: () => ({ activeIndex, matches, options, query }),
    next: () => {
      if (matches.length === 0) return null;
      activeIndex = (activeIndex + 1) % matches.length;
      const m = matches[activeIndex];
      if (!m) return null;
      revealSearchMatch(editor, m);
      notify();
      return m;
    },
    previous: () => {
      if (matches.length === 0) return null;
      activeIndex = activeIndex <= 0 ? matches.length - 1 : activeIndex - 1;
      const m = matches[activeIndex];
      if (!m) return null;
      revealSearchMatch(editor, m);
      notify();
      return m;
    },
    setQuery: (nextQuery: string, nextOptions?: SearchOptions) => {
      query = nextQuery;
      if (nextOptions) options = nextOptions;
      recompute();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Creates a decoration entry highlighting search matches from a search controller. */
export function createSearchDecorationSource(
  controller: ReturnType<typeof createSearchController>,
  pluginKey = 'search-matches'
): DecorationEntry {
  const entry: DecorationEntry = {
    decorate: () => {
      const { activeIndex, matches } = controller.getSnapshot();
      return matches.map((m, i) => ({
        highlight: i === activeIndex ? 'find-active' : 'find',
        key: `${pluginKey}:${i}`,
        kind: 'find' as const,
        range: { anchor: m.anchor, focus: m.focus },
      }));
    },
    observe: ({ refresh }) => controller.subscribe(refresh),
    pluginKey,
  };
  return Object.freeze(entry);
}
