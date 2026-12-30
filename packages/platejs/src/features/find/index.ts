import {
  allBlocks,
  allowsTransfer,
  componentFacet,
  contributionFacet,
  decorationFacet,
  type DecorationEntry,
  definePlugin,
  draw,
  type Editor,
  editorOf,
  type EditorState,
  type ElementNode,
  ends,
  facet,
  type FacetNode,
  getPluginStore,
  hasEdits,
  lifecycleFacet,
  type NodeKey,
  pluginStoreFacet,
  type Point,
  provide,
  type Receipt,
  replace,
  runsIn,
  select,
  span,
  type Span,
  type StateStore,
  type Transaction,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  applyPreserveCase,
  assertSafeSearchRegex,
  expandSearchReplacement,
} from '../../search';

export { applyPreserveCase, assertSafeSearchRegex, expandSearchReplacement };

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

/** Text match result pairing anchor and focus points with the matched string. */
export interface FindSearchMatch {
  readonly anchor: Point;
  readonly focus: Point;
  readonly groups?: ReadonlyArray<string | undefined>;
  readonly namedGroups?: Readonly<Record<string, string | undefined>>;
  readonly text: string;
}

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

/** A single search match with an opaque non-renumbering ID and its document span. */
export type FindMatch = Readonly<{
  id: string;
  range: Span;
}>;

/** Match and its global reading-order index returned by point lookup. */
export type FindMatchLocation = Readonly<{
  index: number;
  match: FindMatch;
}>;

/** Reactive scalar search status for `FindPlugin`. */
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
export interface FindPluginOptions extends FindOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const DEFAULT_FIND_OPTIONS: FindPluginOptions = {
  caseSensitive: false,
  query: '',
  regexp: false,
  wholeWord: false,
};

type Query = Required<FindOptions>;

interface FindHit {
  readonly groups?: ReadonlyArray<string | undefined>;
  readonly key: NodeKey;
  readonly match: FindMatch;
  readonly namedGroups?: Readonly<Record<string, string | undefined>>;
  readonly range: Span;
  readonly text: string;
}

interface FindController {
  readonly decorate: (visible: readonly Span[]) => readonly Decoration[];
  readonly dispose: () => void;
  readonly find: (query: string, opts?: FindOptions) => FindSearchMatch[];
  readonly getQuery: () => string;
  readonly matchAt: (pt: Point) => FindMatchLocation | null;
  readonly matches: (opts?: { root?: string }) => readonly FindMatch[];
  readonly move: (delta: -1 | 1) => void;
  readonly observe: (refresh: () => void) => () => void;
  readonly onCommit: (receipt: Receipt) => void;
  readonly replace: (
    replacement: string,
    opts?: FindReplaceOptions,
    tx?: Transaction
  ) => boolean;
  readonly replaceAll: (
    replacement: string,
    opts?: FindReplaceOptions,
    tx?: Transaction
  ) => number;
  readonly search: (query: string, opts?: FindOptions) => void;
  readonly select: (tx?: Transaction) => boolean;
  readonly setActiveIndex: (index: number) => boolean;
}

const FIND_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, FindController>();

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

function normalizeRootKey(root?: string | null): string | undefined {
  return typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;
}

const WORD_EDGE = String.raw`[\p{L}\p{N}\p{M}_]`;

function compilePattern(options: Query): RegExp {
  const { caseSensitive, query, regexp, wholeWord } = options;
  let flags = caseSensitive ? 'g' : 'gi';
  let source = query;
  if (regexp) {
    assertSafeSearchRegex(query);
    try {
      ({ source } = new RegExp(query, 'u'));
      flags += 'u';
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  } else {
    flags += 'u';
    source = query.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  }
  if (wholeWord) {
    const edge = flags.includes('u') ? WORD_EDGE : '[a-zA-Z0-9_]';
    source = `(?:(?<!${edge})|(?!${edge}))(?:${source})(?:(?!${edge})|(?<!${edge}))`;
  }
  return new RegExp(source, flags);
}

function scanState(
  state: EditorState,
  query: Query,
  priorHits: readonly FindHit[],
  nextSeq: () => number
): FindHit[] {
  if (!query.query) return [];
  const re = compilePattern(query);
  const priorByKeyPos = new Map<string, FindHit>();
  for (const hit of priorHits) {
    priorByKeyPos.set(
      `${hit.key}:${hit.range.anchor.pos}:${hit.range.focus.pos}`,
      hit
    );
  }

  const hits: FindHit[] = [];
  const roots: Array<string | undefined> = [undefined];
  for (const name of state.doc.roots()) {
    if (name !== 'main') roots.push(name);
  }

  for (const root of roots) {
    for (const block of allBlocks(state, root)) {
      const segments: Array<{
        docFrom: number;
        textEnd: number;
        textStart: number;
      }> = [];
      let text = '';
      for (const run of runsIn(
        state.doc,
        span(block.start, block.end, block.root)
      )) {
        const start = text.length;
        text += run.text;
        segments.push({
          docFrom: run.from,
          textEnd: text.length,
          textStart: start,
        });
      }
      if (!text) continue;

      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        if (!m[0] || m.index === undefined) continue;
        const start = m.index;
        const end = start + m[0].length;
        const firstSeg = segments.find(
          (seg) => seg.textStart <= start && start < seg.textEnd
        );
        const lastSeg = segments.find(
          (seg) => seg.textStart < end && end <= seg.textEnd
        );
        if (!firstSeg || !lastSeg) continue;
        const from = firstSeg.docFrom + (start - firstSeg.textStart);
        const to = lastSeg.docFrom + (end - lastSeg.textStart);
        const range = span(from, to, root);
        const prior = priorByKeyPos.get(`${block.key}:${from}:${to}`);
        const id = prior ? prior.match.id : `${block.key}:${nextSeq()}`;
        const match: FindMatch = prior
          ? prior.match
          : Object.freeze({ id, range });
        hits.push({
          groups: m.length > 1 ? m.slice(1) : undefined,
          key: block.key,
          match,
          namedGroups: m.groups,
          range,
          text: m[0],
        });
      }
    }
  }
  return hits;
}

function isRangeWritable(
  editor: Editor,
  state: EditorState,
  range: Span
): boolean {
  if (!allowsTransfer(state, 'cut', range)) return false;
  const checks = facet(editor, contributionFacet)
    .filter(
      (item) =>
        item.id === 'content.non-writable' && typeof item.value === 'function'
    )
    .map((item) => item.value as (node: ElementNode) => unknown);
  if (checks.length === 0) return true;
  for (const entry of state.doc.nodes(range)) {
    const node = entry[2];
    if (
      typeof node === 'object' &&
      node !== null &&
      'type' in node &&
      typeof node.type === 'string'
    ) {
      for (const check of checks) {
        if (check(node)) return false;
      }
    }
  }
  return true;
}

function pickInitialActiveIndex(matches: readonly FindMatch[]): number {
  return matches.length > 0 ? 0 : -1;
}

function revealActiveMatch(editor: Editor, match: FindMatch | null): void {
  if (!match) return;
  for (const contrib of facet(editor, contributionFacet)) {
    if (
      contrib.id === 'dom.revealTarget' &&
      typeof contrib.value === 'function'
    ) {
      (contrib.value as (ed: Editor, range: Span) => void)(editor, match.range);
    }
  }
}

function createFindController(editor: Editor): FindController {
  const store = getPluginStore(
    editor,
    'find'
  ) as unknown as StateStore<FindPluginState>;
  const observers = new Set<() => void>();

  let options: Query = {
    caseSensitive: store.get('caseSensitive') ?? false,
    query: store.get('query') ?? '',
    regexp: store.get('regexp') ?? false,
    wholeWord: store.get('wholeWord') ?? false,
  };
  let hits: readonly FindHit[] = [];
  let matchList: readonly FindMatch[] = Object.freeze([]);
  let activeIndex = -1;
  let version = 0;
  let lastError: Error | null = null;
  let seq = 0;

  const notify = () => {
    for (const refresh of observers) refresh();
  };

  const publish = (
    nextHits: readonly FindHit[],
    nextIndex: number,
    error: Error | null,
    bump: boolean
  ) => {
    hits = nextHits;
    matchList = Object.freeze(nextHits.map((h) => h.match));
    activeIndex =
      nextHits.length === 0
        ? -1
        : Math.max(0, Math.min(nextHits.length - 1, nextIndex));
    lastError = error;
    if (bump) version += 1;
    const activeMatch = matchList[activeIndex] ?? null;
    store.set({
      ...options,
      activeIndex,
      activeMatch,
      count: matchList.length,
      error: lastError,
      version,
    });
    notify();
  };

  const rescan = (reset: boolean) => {
    if (!options.query) {
      publish([], -1, null, true);
      return;
    }
    try {
      const nextHits = scanState(
        editor.state,
        options,
        reset ? [] : hits,
        () => (seq += 1)
      );
      let nextIndex = -1;
      if (nextHits.length > 0) {
        if (reset) {
          nextIndex = pickInitialActiveIndex(nextHits.map((h) => h.match));
        } else {
          const prev = hits[activeIndex];
          const byIdIdx = prev
            ? nextHits.findIndex((h) => h.match.id === prev.match.id)
            : -1;
          nextIndex =
            byIdIdx >= 0
              ? byIdIdx
              : Math.min(Math.max(0, activeIndex), nextHits.length - 1);
        }
      }
      publish(nextHits, nextIndex, null, true);
    } catch (error) {
      publish(
        [],
        -1,
        error instanceof Error ? error : new Error(String(error)),
        true
      );
    }
  };

  const search = (query: string, opts?: FindOptions) => {
    const next: Query = {
      caseSensitive: Boolean(opts?.caseSensitive),
      query,
      regexp: Boolean(opts?.regexp),
      wholeWord: Boolean(opts?.wholeWord),
    };
    const changed =
      next.query !== options.query ||
      next.caseSensitive !== options.caseSensitive ||
      next.wholeWord !== options.wholeWord ||
      next.regexp !== options.regexp;
    options = next;
    rescan(changed);
  };

  const setActiveIndex = (index: number): boolean => {
    if (!Number.isInteger(index) || index < 0 || index >= matchList.length) {
      return false;
    }
    publish(hits, index, lastError, false);
    revealActiveMatch(editor, matchList[index] ?? null);
    return true;
  };

  const applyReplace = (
    replacement: string,
    opts: FindReplaceOptions | undefined,
    all: boolean,
    activeTx?: Transaction
  ): number => {
    if (!options.query) return 0;
    let changed = 0;
    let nextAfter: { readonly pos: number; readonly root: string } | null =
      null;
    const run = (tx: Transaction) => {
      const liveHits = scanState(tx.state, options, hits, () => (seq += 1));
      if (liveHits.length === 0) return;
      const currentIdx = Math.max(
        0,
        Math.min(liveHits.length - 1, activeIndex)
      );
      const targets = all ? [...liveHits].reverse() : [liveHits[currentIdx]];
      for (const hit of targets) {
        const text = expandSearchReplacement(hit, replacement, {
          ...opts,
          regexp: options.regexp,
        });
        if (
          text === hit.text ||
          !isRangeWritable(editor, tx.state, hit.range)
        ) {
          continue;
        }
        const { from, to, root } = ends(hit.range);
        replace(tx, from, to, root, text ? [{ text }] : []);
        if (!all) {
          nextAfter = {
            pos: from + text.length,
            root: normalizeRootKey(root) ?? 'main',
          };
        }
        changed += 1;
      }
    };
    if (activeTx) {
      run(activeTx);
    } else {
      const res = editor.updateResult(run, { merge: false });
      if (res.status === 'refused') return 0;
    }
    if (!all && matchList.length > 0) {
      if (changed > 0 && nextAfter !== null) {
        const after: { readonly pos: number; readonly root: string } =
          nextAfter;
        const nextIdx = matchList.findIndex((m) => {
          const me = ends(m.range);
          return (
            (normalizeRootKey(me.root) ?? 'main') === after.root &&
            me.from >= after.pos
          );
        });
        const targetIdx = nextIdx !== -1 ? nextIdx : 0;
        if (targetIdx !== activeIndex) {
          setActiveIndex(targetIdx);
        }
      } else if (changed === 0) {
        setActiveIndex((activeIndex + 1) % matchList.length);
      }
    }
    return changed;
  };

  return {
    decorate: (visible: readonly Span[]): readonly Decoration[] => {
      if (hits.length === 0) return [];
      const activeMatch = matchList[activeIndex] ?? null;
      const ranges =
        visible.length > 0 ? visible : [span(0, editor.doc.size())];
      const out: Decoration[] = [];
      for (const hit of hits) {
        const he = ends(hit.range);
        const isVisible = ranges.some((v) => {
          const ve = ends(v);
          return ve.root === he.root && he.to >= ve.from && he.from <= ve.to;
        });
        if (!isVisible) continue;
        const isActive = activeMatch === hit.match;
        out.push(
          {
            highlight: isActive ? 'editor-search-current' : 'editor-search',
            key: hit.match.id,
            kind: 'find',
            range: hit.range,
          },
          {
            kind: 'mark',
            range: hit.range,
            spec: draw({
              attrs: isActive
                ? { 'data-find-active': 'true', 'data-find-match': 'true' }
                : { 'data-find-match': 'true' },
              tag: 'mark',
            }),
          }
        );
      }
      return out;
    },
    dispose: () => {
      observers.clear();
    },
    find: (query: string, opts?: FindOptions): FindSearchMatch[] => {
      if (!query) return [];
      const compiled: Query = {
        caseSensitive: Boolean(opts?.caseSensitive),
        query,
        regexp: Boolean(opts?.regexp),
        wholeWord: Boolean(opts?.wholeWord),
      };
      let localSeq = 0;
      return scanState(editor.state, compiled, [], () => (localSeq += 1)).map(
        (hit) => ({
          anchor: hit.range.anchor,
          focus: hit.range.focus,
          ...(hit.groups ? { groups: hit.groups } : {}),
          ...(hit.namedGroups ? { namedGroups: hit.namedGroups } : {}),
          text: hit.text,
        })
      );
    },
    getQuery: () => options.query,
    matchAt: (pt: Point): FindMatchLocation | null => {
      const ptRoot = normalizeRootKey(pt.root);
      const index = matchList.findIndex(({ range }) => {
        const { from, to, root } = ends(range);
        return (
          normalizeRootKey(root) === ptRoot && pt.pos >= from && pt.pos <= to
        );
      });
      return index === -1 ? null : { index, match: matchList[index] };
    },
    matches: (opts?: { root?: string }): readonly FindMatch[] => {
      if (opts?.root === undefined) return matchList;
      const wantRoot = normalizeRootKey(opts.root);
      return Object.freeze(
        matchList.filter(
          (m) => normalizeRootKey(selectionRoot(m.range)) === wantRoot
        )
      );
    },
    move: (delta: -1 | 1) => {
      if (matchList.length === 0) return;
      const next = (activeIndex + delta + matchList.length) % matchList.length;
      setActiveIndex(next);
    },
    observe: (refresh) => {
      observers.add(refresh);
      return () => {
        observers.delete(refresh);
      };
    },
    onCommit: (receipt) => {
      if (options.query && hasEdits(receipt)) rescan(false);
    },
    replace: (replacement, opts, activeTx) =>
      applyReplace(replacement, opts, false, activeTx) > 0,
    replaceAll: (replacement, opts, activeTx) =>
      applyReplace(replacement, opts, true, activeTx),
    search,
    select: (activeTx) => {
      const active = matchList[activeIndex];
      if (!active) return false;
      if (activeTx) {
        select(activeTx, active.range);
        return true;
      }
      return (
        editor.updateResult((tx) => select(tx, active.range)).status !==
        'refused'
      );
    },
    setActiveIndex,
  };
}

function controller(editor: Editor): FindController {
  const existing = FIND_RUNTIMES.get(editor);
  if (existing) return existing;
  throw new Error('Find requires an installed FindPlugin controller.');
}

/** Document-wide search, navigation and replacement with view-local highlights. */
export const FindPlugin = definePlugin<FindPluginOptions>({
  build: ({ options }) => {
    const nodes: FacetNode[] = [
      provide(pluginStoreFacet, {
        initialState: (): FindPluginState => ({
          activeIndex: -1,
          activeMatch: null,
          caseSensitive: options.caseSensitive ?? false,
          count: 0,
          error: null,
          query: options.query ?? '',
          regexp: options.regexp ?? false,
          version: 0,
          wholeWord: options.wholeWord ?? false,
        }),
        key: 'find',
      }),
      provide(lifecycleFacet, {
        key: 'find',
        mount: ({ editor }) => {
          const ctrl = createFindController(editor);
          FIND_RUNTIMES.set(editor, ctrl);
          return () => {
            ctrl.dispose();
            if (FIND_RUNTIMES.get(editor) === ctrl) {
              FIND_RUNTIMES.delete(editor);
            }
          };
        },
        onCommit: ({ editor, receipt }) => {
          FIND_RUNTIMES.get(editor)?.onCommit(receipt);
        },
      }),
      provide(decorationFacet, {
        decorate: ({ editor, visible }) =>
          FIND_RUNTIMES.get(editor)?.decorate(visible) ?? [],
        observe: ({ editor, refresh }) =>
          FIND_RUNTIMES.get(editor)?.observe(refresh) ?? (() => {}),
        pluginKey: 'find',
      }),
    ];
    if (options.component != null) {
      nodes.push(
        provide(componentFacet, {
          component: options.component,
          type: 'find',
        })
      );
    }
    return nodes;
  },
  key: 'find',
  options: DEFAULT_FIND_OPTIONS,
});

/** Runs a stateless text match scan across every root in `editor` without mutating search state. */
export const findMatches = (
  editor: Editor,
  query: string,
  opts?: FindOptions
): FindSearchMatch[] => controller(editor).find(query, opts);

/** Returns the active search query string on `editor`. */
export const findGetQuery = (editor: Editor): string =>
  controller(editor).getQuery();

/** Looks up the find match covering `pt` on `editor`, or `null` when none covers it. */
export const findMatchAt = (
  editor: Editor,
  pt: Point
): FindMatchLocation | null => controller(editor).matchAt(pt);

/** Lists all current search matches on `editor`, optionally filtered to one root. */
export const findGetMatches = (
  editor: Editor,
  opts?: Readonly<{ root?: string }>
): readonly FindMatch[] => controller(editor).matches(opts);

/** Steps the active find match forward (`1`) or backward (`-1`) on `editor`. */
export const findMove = (editor: Editor, delta: -1 | 1): void => {
  controller(editor).move(delta);
};

/** Executes a document-wide search with `query` and optional matching flags on `editor`. */
export const findSearch = (
  editor: Editor,
  query: string,
  opts?: FindOptions
): void => {
  controller(editor).search(query, opts);
};

/** Sets the active search match index on `editor` and reveals it when valid. */
export const findSetActiveIndex = (editor: Editor, index: number): boolean =>
  controller(editor).setActiveIndex(index);

/** Replaces the active search match on `target` (editor or active transaction). */
export const findReplace = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): boolean => {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return controller(editor).replace(
    replacement,
    opts,
    isTx(target) ? target : undefined
  );
};

/** Replaces every search match on `target` and returns the number of replacements applied. */
export const findReplaceAll = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): number => {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return controller(editor).replaceAll(
    replacement,
    opts,
    isTx(target) ? target : undefined
  );
};

/** Selects the active search match range in `target`. */
export const findSelect = (target: Editor | Transaction): boolean => {
  const editor = editorOf(target);
  return controller(editor).select(isTx(target) ? target : undefined);
};

/** Updates the active search query on `target` using default search options. */
export const findSetQuery = (
  target: Editor | Transaction,
  query: string
): void => {
  const editor = editorOf(target);
  controller(editor).search(query);
};
