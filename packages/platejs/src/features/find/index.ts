import {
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
  isElementNode,
  isTextblock,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  pluginStoreFacet,
  type Point,
  provide,
  type Receipt,
  replace,
  select,
  span,
  type Span,
  type StateStore,
  type Transaction,
  widthOf,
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

type Query = Required<FindOptions>;
const toQuery = (query: string, opts?: FindOptions): Query => ({
  caseSensitive: Boolean(opts?.caseSensitive),
  query,
  regexp: Boolean(opts?.regexp),
  wholeWord: Boolean(opts?.wholeWord),
});

interface FindHit {
  readonly groups?: ReadonlyArray<string | undefined>;
  readonly key: NodeKey;
  readonly match: FindMatch;
  readonly namedGroups?: Readonly<Record<string, string | undefined>>;
  readonly range: Span;
  readonly text: string;
}

type FindController = ReturnType<typeof createFindController>;

const FIND_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, FindController>();

const isTx = (target: Editor | Transaction): target is Transaction =>
  'step' in target && 'start' in target;

const normalizeRootKey = (root?: string | null): string | undefined =>
  typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;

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

/** Finds the match that a hit had before an edit, so that it keeps its id. */
type Recall = (key: NodeKey, from: number, to: number) => FindMatch | undefined;

/** Searches the blocks of text in a range. */
function scanRange(
  state: EditorState,
  pattern: RegExp,
  range: Span,
  recall: Recall,
  nextSeq: () => number
): FindHit[] {
  const root = selectionRoot(range);
  const hits: FindHit[] = [];
  const holdsText = new Map<string, boolean>();
  const nodes = state.doc.nodes(range)[Symbol.iterator]();
  for (let step = nodes.next(); !step.done;) {
    const [key, at, node] = step.value;
    let isBlock = false;
    if (isElementNode(node)) {
      isBlock = holdsText.get(node.type) ?? isTextblock(state, node.type);
      holdsText.set(node.type, isBlock);
    }
    step = nodes.next(isBlock);
    if (!isBlock || !isElementNode(node)) continue;

    let text = '';
    /** Where each text starts, in the block and in the document. */
    const runs: Array<readonly [start: number, pos: number]> = [];
    const read = (children: readonly NodeJSON[], start: number) => {
      let pos = start;
      for (const child of children) {
        if (isElementNode(child)) read(child.children, pos + 1);
        else if (child.text) {
          runs.push([text.length, pos]);
          text += child.text;
        }
        pos += widthOf(state, child);
      }
    };
    read(node.children, at.pos + 1);
    const placeOf = (offset: number) => {
      const [start, pos] = runs.findLast((run) => run[0] <= offset) ?? [0, 0];
      return pos + offset - start;
    };

    pattern.lastIndex = 0;
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      const [found] = m;
      if (!found) {
        const letter = text.codePointAt(m.index) ?? 0;
        pattern.lastIndex = m.index + (letter > 0xff_ff ? 2 : 1);
        continue;
      }
      const from = placeOf(m.index);
      const to = placeOf(m.index + found.length - 1) + 1;
      const match =
        recall(key, from, to) ?? matchOf(`${key}:${nextSeq()}`, from, to, root);
      hits.push({
        groups: m.length > 1 ? m.slice(1) : undefined,
        key,
        match,
        namedGroups: m.groups,
        range: match.range,
        text: found,
      });
    }
  }
  return hits;
}

const matchOf = (
  id: string,
  from: number,
  to: number,
  root: string | undefined
): FindMatch => Object.freeze({ id, range: span(from, to, root) });

/** The hits in one document, by root. */
interface Scan {
  readonly doc: EditorState['doc'];
  readonly roots: ReadonlyMap<string | undefined, readonly FindHit[]>;
}
const hitsOf = (scan: Scan): FindHit[] => [...scan.roots.values()].flat();

/** Searches the blocks that changed since the last scan. The hits in the others move along with them. */
function scanDoc(
  state: EditorState,
  pattern: RegExp,
  last: Scan | null,
  nextSeq: () => number
): Scan {
  const { doc } = state;
  const roots = new Map<string | undefined, readonly FindHit[]>();
  for (const root of [
    undefined,
    ...doc.roots().filter((name) => name !== 'main'),
  ]) {
    const prior = last?.roots.get(root) ?? [];
    const size = doc.size(root);
    if (!last) {
      const all = span(0, size, root);
      roots.set(
        root,
        scanRange(state, pattern, all, () => undefined, nextSeq)
      );
      continue;
    }
    const placeIn = (each: Scan['doc'], index: number) =>
      each.point([index], 0, root)?.pos ?? each.size(root);
    const hits: FindHit[] = [];
    let next = 0;
    let by = 0;
    const passed = (until: number) => {
      const start = next;
      while ((prior[next]?.range.anchor.pos ?? until) < until) next += 1;
      return prior.slice(start, next);
    };
    const keep = (until: number) => {
      for (const hit of passed(until)) {
        const { from, to } = ends(hit.range);
        const match = by
          ? matchOf(hit.match.id, from + by, to + by, root)
          : hit.match;
        hits.push(by ? { ...hit, match, range: match.range } : hit);
      }
    };
    for (const [from, to, start, end] of doc.splices(last.doc, root)) {
      keep(placeIn(last.doc, from));
      const stop = placeIn(last.doc, to);
      const known = new Map(
        passed(stop).map((hit) => {
          const place = ends(hit.range);
          return [`${hit.key}:${place.from}:${place.to}`, hit.match];
        })
      );
      const before = by;
      const changed = span(placeIn(doc, start), placeIn(doc, end), root);
      by = changed.focus.pos - stop;
      // What stands before the edit in a block moved with the blocks above it, and what stands after with the ones below.
      const recall: Recall = (key, low, high) => {
        for (const shift of [before, by]) {
          const name = `${key}:${low - shift}:${high - shift}`;
          const match = known.get(name);
          if (!match) continue;
          known.delete(name);
          return shift ? matchOf(match.id, low, high, root) : match;
        }
        return undefined;
      };
      if (changed.anchor.pos < changed.focus.pos) {
        for (const hit of scanRange(state, pattern, changed, recall, nextSeq)) {
          hits.push(hit);
        }
      }
    }
    keep(Infinity);
    roots.set(root, hits);
  }
  return { doc, roots };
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
    if (isElementNode(node) && checks.some((check) => check(node))) {
      return false;
    }
  }
  return true;
}

const MATCH =
  /*#__PURE__*/
  draw({ attrs: { 'data-find-match': 'true' }, tag: 'mark' });
const CURRENT =
  /*#__PURE__*/
  draw({
    attrs: { 'data-find-active': 'true', 'data-find-match': 'true' },
    tag: 'mark',
  });

function revealActiveMatch(editor: Editor, match: FindMatch | null): void {
  if (!match) return;
  for (const { id, value } of facet(editor, contributionFacet)) {
    if (id === 'dom.revealTarget' && typeof value === 'function') {
      (value as (ed: Editor, range: Span) => void)(editor, match.range);
    }
  }
}

function createFindController(editor: Editor) {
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
  /** Null while the query is new or wrong. */
  let pattern: RegExp | null = null;
  let scan: Scan | null = null;
  let hits: readonly FindHit[] = [];
  let matchList: readonly FindMatch[] = Object.freeze([]);
  let activeIndex = -1;
  let version = 0;
  let lastError: Error | null = null;
  let seq = 0;

  const notify = () => {
    for (const refresh of observers) refresh();
  };

  const scanNow = (state: EditorState): Scan => {
    pattern ??= compilePattern(options);
    return scanDoc(state, pattern, scan, () => (seq += 1));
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
  };

  const rescan = (reset: boolean) => {
    if (reset) [pattern, scan] = [null, null];
    if (!options.query) {
      publish([], -1, null, true);
      return;
    }
    try {
      scan = scanNow(editor.state);
      const nextHits = hitsOf(scan);
      let nextIndex = -1;
      if (nextHits.length > 0) {
        const prev = reset ? undefined : hits[activeIndex];
        const byIdIdx = prev
          ? nextHits.findIndex((h) => h.match.id === prev.match.id)
          : -1;
        nextIndex = reset
          ? 0
          : byIdIdx >= 0
            ? byIdIdx
            : Math.min(Math.max(0, activeIndex), nextHits.length - 1);
      }
      publish(nextHits, nextIndex, null, true);
    } catch (error) {
      scan = null;
      publish(
        [],
        -1,
        error instanceof Error ? error : new Error(String(error)),
        true
      );
    }
  };

  const search = (query: string, opts?: FindOptions) => {
    const next = toQuery(query, opts);
    const changed =
      next.query !== options.query ||
      next.caseSensitive !== options.caseSensitive ||
      next.wholeWord !== options.wholeWord ||
      next.regexp !== options.regexp;
    options = next;
    rescan(changed);
    notify();
  };

  const setActiveIndex = (index: number): boolean => {
    if (!Number.isInteger(index) || index < 0 || index >= matchList.length) {
      return false;
    }
    publish(hits, index, lastError, false);
    notify();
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
      const liveHits = hitsOf(scanNow(tx.state));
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
    if (activeTx) run(activeTx);
    else if (editor.updateResult(run, { merge: false }).status === 'refused') {
      return 0;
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
        if (targetIdx !== activeIndex) setActiveIndex(targetIdx);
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
            spec: isActive ? CURRENT : MATCH,
          }
        );
      }
      return out;
    },
    dispose: () => observers.clear(),
    find: (query: string, opts?: FindOptions): FindSearchMatch[] => {
      if (!query) return [];
      let localSeq = 0;
      const all = scanDoc(
        editor.state,
        compilePattern(toQuery(query, opts)),
        null,
        () => (localSeq += 1)
      );
      return hitsOf(all).map((hit) => ({
        anchor: hit.range.anchor,
        focus: hit.range.focus,
        ...(hit.groups && { groups: hit.groups }),
        ...(hit.namedGroups && { namedGroups: hit.namedGroups }),
        text: hit.text,
      }));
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
    observe: (refresh: () => void) => {
      observers.add(refresh);
      return () => {
        observers.delete(refresh);
      };
    },
    // A view reads its decorations again after each commit, so this does not ask it to.
    onCommit: ({ before, after }: Receipt) => {
      // An undo of several edits lists no steps, so the documents have to tell.
      if (options.query && before.doc !== after.doc) rescan(false);
    },
    replace: (
      replacement: string,
      opts?: FindReplaceOptions,
      activeTx?: Transaction
    ) => applyReplace(replacement, opts, false, activeTx) > 0,
    replaceAll: (
      replacement: string,
      opts?: FindReplaceOptions,
      activeTx?: Transaction
    ) => applyReplace(replacement, opts, true, activeTx),
    search,
    select: (activeTx?: Transaction) => {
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

function writableController(target: Editor | Transaction) {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return { ctrl: controller(editor), tx: isTx(target) ? target : undefined };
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
  options: { caseSensitive: false, query: '', regexp: false, wholeWord: false },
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
  const { ctrl, tx } = writableController(target);
  return ctrl.replace(replacement, opts, tx);
};

/** Replaces every search match on `target` and returns the number of replacements applied. */
export const findReplaceAll = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): number => {
  const { ctrl, tx } = writableController(target);
  return ctrl.replaceAll(replacement, opts, tx);
};

/** Selects the active search match range in `target`. */
export const findSelect = (target: Editor | Transaction): boolean =>
  controller(editorOf(target)).select(isTx(target) ? target : undefined);

/** Updates the active search query on `target` using default search options. */
export const findSetQuery = (target: Editor | Transaction, query: string) =>
  findSearch(editorOf(target), query);
