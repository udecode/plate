import {
  definePlugin,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  pathStartsWith,
  type Point,
  type Range,
  type RootKey,
  SelectionApi,
} from '../../core';
import {
  expandSearchReplacement,
  findTextMatches,
  replaceAllMatches,
} from '../../search';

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

/** Configuration options for the find-and-replace plugin. */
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

function normalizeRootKey(root?: RootKey | null): string | undefined {
  return typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;
}

function collectSearchRoots(
  editor: Editor
): ReadonlyArray<readonly [string | undefined, readonly Descendant[]]> {
  const out: Array<readonly [string | undefined, readonly Descendant[]]> = [
    [undefined, editor.read.children('main')],
  ];
  const seen = new Set<string>(['main']);
  const namedRoots =
    typeof editor.read.roots === 'function' ? editor.read.roots() : [];
  for (const entry of namedRoots) {
    const rootName = entry?.root;
    if (!rootName || seen.has(rootName)) continue;
    seen.add(rootName);
    const nodes = editor.read.children(rootName);
    if (nodes && nodes.length > 0) {
      out.push([rootName, nodes]);
    }
  }
  return out;
}

function tagPointWithRoot(point: Point, root: string | undefined): Point {
  return root !== undefined
    ? Object.freeze({ offset: point.offset, path: point.path, root })
    : Object.freeze({ offset: point.offset, path: point.path });
}

function computeRootMatches(
  nodes: readonly Descendant[],
  query: string,
  options: FindOptions,
  root?: string,
  startIndex = 0
): { readonly error: Error | null; readonly matches: readonly FindMatch[] } {
  if (!query) return { error: null, matches: [] };
  const normRoot = normalizeRootKey(root);
  try {
    const raw = findTextMatches(nodes, query, {
      caseSensitive: options.caseSensitive,
      regexp: options.regexp,
      wholeWord: options.wholeWord,
    });
    return {
      error: null,
      matches: Object.freeze(
        raw.map((m, idx) => {
          const anchor = tagPointWithRoot(m.anchor, normRoot);
          const focus = tagPointWithRoot(m.focus, normRoot);
          return Object.freeze({
            id: `find:${startIndex + idx}`,
            range: Object.freeze(
              normRoot !== undefined
                ? { anchor, focus, root: normRoot }
                : { anchor, focus }
            ),
          });
        })
      ),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      matches: [],
    };
  }
}

interface ChildRootRef {
  readonly ownerPath: Path;
  readonly rootName: string;
}

function collectChildRootRefs(
  nodes: readonly Descendant[],
  prefix: Path = [],
  out: ChildRootRef[] = []
): readonly ChildRootRef[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...prefix, i];
    const rec = node as Readonly<Record<string, unknown>>;
    for (const field of ['childRoots', 'contentRoots'] as const) {
      const map = rec[field];
      if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
      for (const value of Object.values(map as Record<string, unknown>)) {
        if (typeof value === 'string' && value.length > 0 && value !== 'main') {
          out.push({ ownerPath: path, rootName: value });
        }
      }
    }
    if (node.children.length > 0) {
      collectChildRootRefs(node.children, path, out);
    }
  }
  return out;
}

function computeAllRootMatches(
  editor: Editor,
  query: string,
  options: FindOptions
): { readonly error: Error | null; readonly matches: readonly FindMatch[] } {
  if (!query) return { error: null, matches: [] };
  const allMatches: FindMatch[] = [];
  const visited = new Set<string>(['main']);

  const scanRoot = (
    rootName: string | undefined,
    nodes: readonly Descendant[]
  ): Error | null => {
    const normRoot = normalizeRootKey(rootName);
    let raw: ReturnType<typeof findTextMatches>;
    try {
      raw = findTextMatches(nodes, query, {
        caseSensitive: options.caseSensitive,
        regexp: options.regexp,
        wholeWord: options.wholeWord,
      });
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }

    const emitMatch = (m: (typeof raw)[number]): void => {
      const anchor = tagPointWithRoot(m.anchor, normRoot);
      const focus = tagPointWithRoot(m.focus, normRoot);
      allMatches.push(
        Object.freeze({
          id: `find:${allMatches.length}`,
          range: Object.freeze(
            normRoot !== undefined
              ? { anchor, focus, root: normRoot }
              : { anchor, focus }
          ),
        })
      );
    };

    const childRefs = collectChildRootRefs(nodes);
    let matchIdx = 0;

    for (const ref of childRefs) {
      while (matchIdx < raw.length) {
        const mPath = raw[matchIdx].anchor.path;
        if (
          comparePaths(mPath, ref.ownerPath) > 0 &&
          !pathStartsWith(mPath, ref.ownerPath)
        ) {
          break;
        }
        emitMatch(raw[matchIdx]);
        matchIdx += 1;
      }
      if (visited.has(ref.rootName)) continue;
      visited.add(ref.rootName);
      const childNodes = editor.read.children(ref.rootName);
      if (childNodes && childNodes.length > 0) {
        const err = scanRoot(ref.rootName, childNodes);
        if (err) return err;
      }
    }

    while (matchIdx < raw.length) {
      emitMatch(raw[matchIdx]);
      matchIdx += 1;
    }

    return null;
  };

  const mainErr = scanRoot(undefined, editor.read.children('main'));
  if (mainErr) return { error: mainErr, matches: [] };

  const namedRoots =
    typeof editor.read.roots === 'function' ? editor.read.roots() : [];
  for (const entry of namedRoots) {
    const rootName = entry?.root;
    if (!rootName || visited.has(rootName)) continue;
    visited.add(rootName);
    const nodes = editor.read.children(rootName);
    if (nodes && nodes.length > 0) {
      const err = scanRoot(rootName, nodes);
      if (err) return { error: err, matches: [] };
    }
  }

  return { error: null, matches: Object.freeze(allMatches) };
}

type MatchVisibility =
  | Readonly<{ kind: 'hidden' }>
  | Readonly<{ kind: 'unmeasured' }>
  | Readonly<{ kind: 'visible'; rect: DOMRect }>;

function getLaidOutDom(editor: Editor) {
  const dom = editor.api?.dom as
    | {
        readonly editable?: () => {
          readonly getBoundingClientRect?: () => DOMRect;
        } | null;
        readonly resolveDOMNode?: (target: unknown) => {
          readonly getBoundingClientRect?: () => DOMRect;
        } | null;
        readonly resolveDOMRange?: (range: Range) => {
          readonly getBoundingClientRect?: () => DOMRect;
          readonly startContainer?: {
            readonly closest?: (selector: string) => unknown;
            readonly nodeType?: number;
            readonly parentElement?: {
              readonly closest?: (selector: string) => unknown;
            } | null;
          } | null;
        } | null;
        readonly visibleRect?: (
          el: unknown
        ) => Readonly<{ top: number }> | null;
      }
    | undefined;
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
}

function readMatchVisibility(
  editor: Editor,
  dom: NonNullable<ReturnType<typeof getLaidOutDom>>['dom'],
  match: FindMatch,
  options?: Readonly<{ allowClosedDetails?: boolean }>
): MatchVisibility {
  const domRange = dom.resolveDOMRange?.(match.range);
  if (domRange) {
    if (typeof domRange.getBoundingClientRect !== 'function') {
      return { kind: 'unmeasured' };
    }
    const rect = domRange.getBoundingClientRect();
    if (rect.height > 0) return { kind: 'visible', rect };
    if (options?.allowClosedDetails) {
      const sc = domRange.startContainer;
      const container = sc?.nodeType === 1 ? sc : sc?.parentElement;
      if (container?.closest?.('details:not([open])')) {
        return { kind: 'unmeasured' };
      }
    }
    return { kind: 'hidden' };
  }

  // An unmounted match inside a visibly mounted block host (such as a Mermaid
  // diagram in preview mode) is hidden; an unmounted block host is virtualized.
  const topIndex = match.range.anchor.path[0];
  const matchRoot = normalizeRootKey(SelectionApi.root(match.range));
  const viewRoot = normalizeRootKey(editor.read.view?.root?.());
  const topNode =
    topIndex === undefined
      ? null
      : matchRoot === viewRoot
        ? (editor.read.children(viewRoot)[topIndex] ?? null)
        : matchRoot === undefined
          ? (editor.read.value().children[topIndex] ?? null)
          : (editor.read.children(matchRoot)[topIndex] ?? null);
  const host = topNode ? dom.resolveDOMNode?.(topNode) : null;
  if (
    host &&
    typeof host.getBoundingClientRect === 'function' &&
    host.getBoundingClientRect().height > 0
  ) {
    return { kind: 'hidden' };
  }
  return { kind: 'unmeasured' };
}

function pickFirstVisibleMatchBelowViewportTop(
  editor: Editor,
  matches: readonly FindMatch[]
): number {
  const count = matches.length;
  if (count === 0) return -1;
  const laidOut = getLaidOutDom(editor);
  if (!laidOut) return 0;

  const { dom, editable, editableRect } = laidOut;
  const visibleTop =
    dom.visibleRect?.(editable)?.top ?? Math.max(0, editableRect.top);
  const firstShown = (
    start: number,
    end: number
  ): readonly [number, MatchVisibility] => {
    for (let index = start; index < end; index += 1) {
      const vis = readMatchVisibility(editor, dom, matches[index]);
      if (vis.kind !== 'hidden') return [index, vis];
    }
    return [end, { kind: 'hidden' }];
  };

  const viewRoot = normalizeRootKey(editor.read.view?.root?.());
  const hasCrossRoot = matches.some(
    (m) => normalizeRootKey(SelectionApi.root(m.range)) !== viewRoot
  );
  if (hasCrossRoot) {
    let fallback = -1;
    for (let index = 0; index < count; index += 1) {
      const vis = readMatchVisibility(editor, dom, matches[index]);
      if (vis.kind === 'hidden') continue;
      if (fallback < 0) fallback = index;
      if (vis.kind === 'unmeasured') return fallback;
      if (vis.rect.bottom > visibleTop) return index;
    }
    return Math.max(fallback, 0);
  }

  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const [probe, vis] = firstShown(mid, high);
    if (vis.kind === 'unmeasured') {
      const [first] = firstShown(0, count);
      return first < count ? first : 0;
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
  return target < count ? target : 0;
}

function skipHiddenMatchIndex(
  editor: Editor,
  matches: readonly FindMatch[],
  startIndex: number,
  delta: -1 | 1
): number {
  const count = matches.length;
  if (count <= 1 || startIndex < 0 || startIndex >= count) return startIndex;
  const laidOut = getLaidOutDom(editor);
  if (!laidOut) return startIndex;
  if (
    readMatchVisibility(editor, laidOut.dom, matches[startIndex], {
      allowClosedDetails: true,
    }).kind !== 'hidden'
  ) {
    return startIndex;
  }
  for (let step = 1; step < count; step += 1) {
    const candidate = (startIndex + step * delta + count) % count;
    if (
      readMatchVisibility(editor, laidOut.dom, matches[candidate], {
        allowClosedDetails: true,
      }).kind !== 'hidden'
    ) {
      return candidate;
    }
  }
  return startIndex;
}

function revealActiveMatch(editor: Editor, match: FindMatch | null): void {
  if (!match) return;
  try {
    editor.api?.dom?.reveal?.(match.range);
  } catch {
    // Non-mounted or headless editor without DOM reveal.
  }
}

interface FindMatchCacheEntry {
  readonly caseSensitive: boolean;
  readonly matches: readonly FindMatch[];
  readonly query: string;
  readonly regexp: boolean;
  readonly root: string | undefined;
  readonly wholeWord: boolean;
}

const findMatchCache = new WeakMap<
  readonly Descendant[],
  FindMatchCacheEntry
>();

function readCachedRootFindMatches(
  children: readonly Descendant[],
  root: string | undefined,
  query: string,
  caseSensitive: boolean,
  regexp: boolean,
  wholeWord: boolean
): readonly FindMatch[] {
  if (!query) return [];
  const normRoot = normalizeRootKey(root);
  const cached = findMatchCache.get(children);
  if (
    cached &&
    cached.root === normRoot &&
    cached.query === query &&
    cached.caseSensitive === caseSensitive &&
    cached.regexp === regexp &&
    cached.wholeWord === wholeWord
  ) {
    return cached.matches;
  }
  const { matches } = computeRootMatches(
    children,
    query,
    {
      caseSensitive,
      regexp,
      wholeWord,
    },
    normRoot
  );
  findMatchCache.set(children, {
    caseSensitive,
    matches,
    query,
    regexp,
    root: normRoot,
    wholeWord,
  });
  return matches;
}

/** Headless plugin providing multi-root find, match navigation, and replace commands. */
export const BaseFindPlugin = definePlugin({
  api: ({ editor, state }) => {
    const readMatches = (filterRoot?: RootKey): readonly FindMatch[] => {
      const query = state.get('query');
      if (!query) return [];
      const all = computeAllRootMatches(editor, query, {
        caseSensitive: state.get('caseSensitive'),
        regexp: state.get('regexp'),
        wholeWord: state.get('wholeWord'),
      }).matches;
      if (filterRoot === undefined) return all;
      const targetRoot = normalizeRootKey(filterRoot);
      return all.filter(
        (m) => normalizeRootKey(SelectionApi.root(m.range)) === targetRoot
      );
    };

    const syncMatchSelection = (
      matches: readonly FindMatch[],
      nextIndex: number,
      reveal = false
    ) => {
      const bounded =
        matches.length === 0
          ? -1
          : ((nextIndex % matches.length) + matches.length) % matches.length;
      const active = bounded >= 0 ? matches[bounded] : null;
      state.set('activeIndex', bounded);
      state.set('activeMatch', active);
      state.set('count', matches.length);
      if (reveal && active) {
        revealActiveMatch(editor, active);
      }
    };

    return {
      find: (query: string, opts?: FindOptions) => {
        const out: Array<{
          readonly anchor: Point;
          readonly focus: Point;
          readonly text: string;
        }> = [];
        for (const [rootName, nodes] of collectSearchRoots(editor)) {
          const hits = findTextMatches(nodes, query, {
            caseSensitive: opts?.caseSensitive,
            regexp: opts?.regexp,
            wholeWord: opts?.wholeWord,
          });
          for (const h of hits) {
            out.push({
              anchor: tagPointWithRoot(h.anchor, rootName),
              focus: tagPointWithRoot(h.focus, rootName),
              text: h.text,
            });
          }
        }
        return out;
      },
      getQuery: (): string => state.get('query'),
      matchAt: (
        point: Readonly<{ offset: number; path: Path; root?: RootKey }>
      ): FindMatchLocation | null => {
        const list = readMatches();
        const ptRoot = normalizeRootKey(point.root);
        for (let i = 0; i < list.length; i += 1) {
          const match = list[i];
          if (normalizeRootKey(SelectionApi.root(match.range)) !== ptRoot) {
            continue;
          }
          if (
            comparePoints(point, match.range.anchor) >= 0 &&
            comparePoints(point, match.range.focus) <= 0
          ) {
            return { index: i, match };
          }
        }
        return null;
      },
      matches: (options?: Readonly<{ root?: RootKey }>): readonly FindMatch[] =>
        readMatches(options?.root),
      move: (delta: -1 | 1): void => {
        const list = readMatches();
        if (list.length === 0) {
          syncMatchSelection(list, -1);
          return;
        }
        const cur = state.get('activeIndex');
        const next = cur < 0 ? (delta > 0 ? 0 : list.length - 1) : cur + delta;
        const bounded = ((next % list.length) + list.length) % list.length;
        const visibleIdx = skipHiddenMatchIndex(editor, list, bounded, delta);
        syncMatchSelection(list, visibleIdx, true);
      },
      search: (query: string, options?: FindOptions): void => {
        const caseSensitive = Boolean(options?.caseSensitive);
        const regexp = Boolean(options?.regexp);
        const wholeWord = Boolean(options?.wholeWord);
        const { error, matches } = computeAllRootMatches(editor, query, {
          caseSensitive,
          regexp,
          wholeWord,
        });
        state.set('query', query);
        state.set('caseSensitive', caseSensitive);
        state.set('regexp', regexp);
        state.set('wholeWord', wholeWord);
        state.set('error', error);
        state.set('version', state.get('version') + 1);
        const initialIdx = pickFirstVisibleMatchBelowViewportTop(
          editor,
          matches
        );
        syncMatchSelection(matches, initialIdx, true);
      },
      setActiveIndex: (index: number): boolean => {
        const list = readMatches();
        if (!Number.isInteger(index) || index < 0 || index >= list.length) {
          return false;
        }
        syncMatchSelection(list, index, true);
        return true;
      },
    };
  },
  commands: ({ editor, state }) => ({
    replace: (replacement: string, options?: FindReplaceOptions): boolean => {
      const match = state.get('activeMatch');
      if (!match) return false;
      const query = state.get('query');
      const searchOpts: FindOptions = {
        caseSensitive: Boolean(state.get('caseSensitive')),
        regexp: Boolean(state.get('regexp')),
        wholeWord: Boolean(state.get('wholeWord')),
      };
      const matchRoot = normalizeRootKey(SelectionApi.root(match.range));
      const targetRoot = matchRoot ?? 'main';
      const len = match.range.focus.offset - match.range.anchor.offset;
      const leaf = editor.read.node(match.range.anchor.path, targetRoot);
      const matchedText =
        leaf && isTextNode(leaf)
          ? leaf.text.slice(
              match.range.anchor.offset,
              match.range.anchor.offset + len
            )
          : '';
      let groups: ReadonlyArray<string | undefined> | undefined;
      let namedGroups: Readonly<Record<string, string | undefined>> | undefined;
      if (searchOpts.regexp && options?.expandCaptures && query) {
        try {
          const re = new RegExp(query, searchOpts.caseSensitive ? 'u' : 'iu');
          const m = re.exec(matchedText);
          if (m) {
            if (m.length > 1) groups = m.slice(1);
            if (m.groups) namedGroups = m.groups;
          }
        } catch {
          // ignore invalid regex
        }
      }
      const nextText = expandSearchReplacement(
        { groups, namedGroups, text: matchedText },
        replacement,
        {
          expandCaptures: options?.expandCaptures,
          preserveCase: options?.preserveCase,
          regexp: searchOpts.regexp,
        }
      );

      const advanceSkipped = () => {
        const { matches } = computeAllRootMatches(editor, query, searchOpts);
        if (matches.length === 0) return;
        const prevIdx = state.get('activeIndex');
        const nextIdx = (Math.max(0, prevIdx) + 1) % matches.length;
        state.set('activeIndex', nextIdx);
        state.set('activeMatch', matches[nextIdx]);
        state.set('count', matches.length);
        state.set('version', state.get('version') + 1);
      };

      if (nextText === matchedText) {
        advanceSkipped();
        return false;
      }

      const commit = editor.tx(
        (tx) => {
          if (len > 0) {
            tx.deleteText(
              match.range.anchor.path,
              match.range.anchor.offset,
              len,
              targetRoot
            );
          }
          if (nextText.length > 0) {
            tx.insertText(
              match.range.anchor.path,
              match.range.anchor.offset,
              nextText,
              targetRoot
            );
          }
        },
        { merge: false, origin: 'find:replace' }
      );
      if (!commit) {
        advanceSkipped();
        return false;
      }
      const { matches } = computeAllRootMatches(editor, query, searchOpts);
      const afterOffset = match.range.anchor.offset + nextText.length;
      const comparePoint = (
        aRoot: string | undefined,
        aPath: Path,
        aOff: number,
        bRoot: string | undefined,
        bPath: Path,
        bOff: number
      ): number => {
        const ra = aRoot ?? 'main';
        const rb = bRoot ?? 'main';
        if (ra !== rb) {
          if (ra === 'main') return -1;
          if (rb === 'main') return 1;
          return ra < rb ? -1 : 1;
        }
        const pCmp = comparePaths(aPath, bPath);
        return pCmp !== 0 ? pCmp : aOff - bOff;
      };
      let nextIdx = -1;
      if (matches.length > 0) {
        nextIdx = matches.findIndex((m) => {
          const mRoot = normalizeRootKey(SelectionApi.root(m.range));
          return (
            comparePoint(
              mRoot,
              m.range.anchor.path,
              m.range.anchor.offset,
              matchRoot,
              match.range.anchor.path,
              afterOffset
            ) >= 0
          );
        });
        if (nextIdx === -1) nextIdx = 0;
      }
      state.set('activeIndex', nextIdx);
      state.set('activeMatch', nextIdx >= 0 ? matches[nextIdx] : null);
      state.set('count', matches.length);
      state.set('version', state.get('version') + 1);
      return true;
    },
    replaceAll: (replacement: string, options?: FindReplaceOptions): number => {
      const query = state.get('query');
      if (!query) return 0;
      const opts = {
        caseSensitive: Boolean(state.get('caseSensitive')),
        expandCaptures: options?.expandCaptures,
        preserveCase: options?.preserveCase,
        regexp: Boolean(state.get('regexp')),
        wholeWord: Boolean(state.get('wholeWord')),
      };
      const roots = collectSearchRoots(editor);
      if (roots.length <= 1) {
        const replaced = replaceAllMatches(editor, query, replacement, opts);
        const { matches } = computeAllRootMatches(editor, query, opts);
        const nextIdx = matches.length === 0 ? -1 : 0;
        state.set('version', state.get('version') + 1);
        state.set('activeIndex', nextIdx);
        state.set('activeMatch', nextIdx >= 0 ? matches[nextIdx] : null);
        state.set('count', matches.length);
        return replaced;
      }
      const perRoot = roots.map(([rootName, nodes]) => ({
        hits: findTextMatches(nodes, query, opts)
          .map((m) => ({
            match: m,
            nextText: expandSearchReplacement(m, replacement, opts),
          }))
          .filter((item) => item.nextText !== item.match.text),
        rootName,
      }));
      const total = perRoot.reduce((sum, item) => sum + item.hits.length, 0);
      if (total === 0) return 0;
      const commit = editor.tx(
        (tx) => {
          for (const { hits, rootName } of perRoot) {
            const targetRoot = rootName ?? 'main';
            for (let i = hits.length - 1; i >= 0; i -= 1) {
              const { match: m, nextText } = hits[i];
              const len = m.focus.offset - m.anchor.offset;
              if (len > 0) {
                tx.deleteText(m.anchor.path, m.anchor.offset, len, targetRoot);
              }
              if (nextText.length > 0) {
                tx.insertText(
                  m.anchor.path,
                  m.anchor.offset,
                  nextText,
                  targetRoot
                );
              }
            }
          }
        },
        { merge: false, origin: 'find:replace-all' }
      );
      if (!commit) return 0;
      const { matches } = computeAllRootMatches(editor, query, opts);
      const nextIdx = matches.length === 0 ? -1 : 0;
      state.set('version', state.get('version') + 1);
      state.set('activeIndex', nextIdx);
      state.set('activeMatch', nextIdx >= 0 ? matches[nextIdx] : null);
      state.set('count', matches.length);
      return total;
    },
    select: (): boolean => {
      const match = state.get('activeMatch');
      if (!match) return false;
      const matchRoot = normalizeRootKey(SelectionApi.root(match.range));
      editor.tx((tx) => {
        tx.setSelection({
          anchor: toCorePoint(match.range.anchor),
          focus: toCorePoint(match.range.focus),
          kind: 'text',
          ...(matchRoot !== undefined ? { root: matchRoot } : {}),
        });
      });
      return true;
    },
    setQuery: (query: string): void => {
      state.set('query', query);
    },
  }),
  decorate: {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: (opts?: unknown) => void;
    }) => {
      const plugin = editor.plugin(BaseFindPlugin);
      if (!plugin.installed) return () => {};
      return plugin.state.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      });
    },
    read: ({
      editor,
      entry,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
    }) => {
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) return [];
      const plugin = editor.plugin(BaseFindPlugin);
      if (!plugin.installed) return [];
      const query = plugin.state.get('query');
      if (!query) return [];

      const viewRoot = normalizeRootKey(editor.read.view?.root?.());
      const matches = readCachedRootFindMatches(
        editor.read.children(viewRoot),
        viewRoot,
        query,
        Boolean(plugin.state.get('caseSensitive')),
        Boolean(plugin.state.get('regexp')),
        Boolean(plugin.state.get('wholeWord'))
      );
      if (matches.length === 0) return [];

      const activeMatch = plugin.state.get('activeMatch');
      const activeRoot = activeMatch
        ? normalizeRootKey(SelectionApi.root(activeMatch.range))
        : undefined;
      const out: Array<{
        readonly attributes: Readonly<Record<string, string | undefined>>;
        readonly key: string;
        readonly range: Range;
      }> = [];

      for (const match of matches) {
        const aCmp = comparePaths(path, match.range.anchor.path);
        const fCmp = comparePaths(path, match.range.focus.path);
        if (aCmp < 0 || fCmp > 0) continue;

        const startOffset =
          aCmp === 0
            ? Math.max(0, Math.min(match.range.anchor.offset, node.text.length))
            : 0;
        const endOffset =
          fCmp === 0
            ? Math.max(
                startOffset,
                Math.min(match.range.focus.offset, node.text.length)
              )
            : node.text.length;
        if (endOffset <= startOffset) continue;

        const isActive =
          activeMatch !== null &&
          activeRoot === viewRoot &&
          pathEquals(activeMatch.range.anchor.path, match.range.anchor.path) &&
          activeMatch.range.anchor.offset === match.range.anchor.offset &&
          pathEquals(activeMatch.range.focus.path, match.range.focus.path) &&
          activeMatch.range.focus.offset === match.range.focus.offset;

        out.push({
          attributes: {
            ...(isActive ? { 'data-find-active': '' } : {}),
            'data-find-id': match.id,
            'data-find-match': '',
          },
          key: viewRoot ? `${viewRoot}:${match.id}` : match.id,
          range: {
            anchor: {
              offset: startOffset,
              path,
              ...(viewRoot !== undefined ? { root: viewRoot } : {}),
            },
            focus: {
              offset: endOffset,
              path,
              ...(viewRoot !== undefined ? { root: viewRoot } : {}),
            },
          },
        });
      }

      return out;
    },
    static: false,
  },
  key: 'find',
  on: {
    commit: ({
      commit,
      editor,
      state,
    }: {
      readonly commit: { readonly docChanged?: boolean };
      readonly editor: Editor;
      readonly state: {
        readonly get: <K extends keyof FindPluginState>(
          key: K
        ) => FindPluginState[K];
        readonly set: <K extends keyof FindPluginState>(
          key: K,
          value: FindPluginState[K]
        ) => void;
      };
    }) => {
      if (!commit.docChanged) return;
      const query = state.get('query');
      if (!query) return;
      const { error, matches } = computeAllRootMatches(editor, query, {
        caseSensitive: Boolean(state.get('caseSensitive')),
        regexp: Boolean(state.get('regexp')),
        wholeWord: Boolean(state.get('wholeWord')),
      });
      const prevIdx = state.get('activeIndex');
      const nextIdx =
        matches.length === 0
          ? -1
          : prevIdx < 0
            ? 0
            : Math.min(prevIdx, matches.length - 1);
      state.set('error', error);
      state.set('activeIndex', nextIdx);
      state.set('activeMatch', nextIdx >= 0 ? matches[nextIdx] : null);
      state.set('count', matches.length);
      state.set('version', state.get('version') + 1);
    },
  },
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
  update: (rawCtx: Record<string, unknown>) => {
    const editor = rawCtx.editor as Editor;
    const store = rawCtx.store as {
      readonly get: <K extends keyof FindPluginState>(
        key: K
      ) => FindPluginState[K];
      readonly set: <K extends keyof FindPluginState>(
        key: K,
        value: FindPluginState[K]
      ) => void;
    };
    const tx = rawCtx.tx as import('../../core').Transaction;
    return {
      replaceAll: (
        replacement: string,
        options?: FindReplaceOptions
      ): number => {
        const query = store.get('query');
        if (!query) return 0;
        const opts = {
          caseSensitive: Boolean(store.get('caseSensitive')),
          expandCaptures: options?.expandCaptures,
          preserveCase: options?.preserveCase,
          regexp: Boolean(store.get('regexp')),
          wholeWord: Boolean(store.get('wholeWord')),
        };
        const roots = collectSearchRoots(editor);
        if (roots.length <= 1) {
          const replaced = replaceAllMatches(
            editor,
            query,
            replacement,
            opts,
            tx
          );
          const { matches } = computeAllRootMatches(editor, query, opts);
          const nextIdx = matches.length === 0 ? -1 : 0;
          store.set('version', store.get('version') + 1);
          store.set('activeIndex', nextIdx);
          store.set('activeMatch', nextIdx >= 0 ? matches[nextIdx] : null);
          store.set('count', matches.length);
          return replaced;
        }
        const perRoot = roots.map(([rootName, nodes]) => ({
          hits: findTextMatches(nodes, query, opts)
            .map((m) => ({
              match: m,
              nextText: expandSearchReplacement(m, replacement, opts),
            }))
            .filter((item) => item.nextText !== item.match.text),
          rootName,
        }));
        const total = perRoot.reduce((sum, item) => sum + item.hits.length, 0);
        if (total === 0) return 0;
        for (const { hits, rootName } of perRoot) {
          const targetRoot = rootName ?? 'main';
          for (let i = hits.length - 1; i >= 0; i -= 1) {
            const { match: m, nextText } = hits[i];
            const len = m.focus.offset - m.anchor.offset;
            if (len > 0) {
              tx.deleteText(m.anchor.path, m.anchor.offset, len, targetRoot);
            }
            if (nextText.length > 0) {
              tx.insertText(
                m.anchor.path,
                m.anchor.offset,
                nextText,
                targetRoot
              );
            }
          }
        }
        const { matches } = computeAllRootMatches(editor, query, opts);
        const nextIdx = matches.length === 0 ? -1 : 0;
        store.set('version', store.get('version') + 1);
        store.set('activeIndex', nextIdx);
        store.set('activeMatch', nextIdx >= 0 ? matches[nextIdx] : null);
        store.set('count', matches.length);
        return total;
      },
    };
  },
});
