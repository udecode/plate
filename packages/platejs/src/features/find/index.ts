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
import { viewFacet } from '../../core/mounted';
import { hostOf, type PluginHost } from '../../core/reader';
import { selectionRoot } from '../../core/tree-selection';
import {
  assertSafeSearchRegex,
  expandSearchReplacement,
} from '../../search/text';
import {
  CURRENT_HIGHLIGHT,
  MATCH_HIGHLIGHT,
  paintsMatches,
  startPainting,
} from './paint';

export {
  applyPreserveCase,
  assertSafeSearchRegex,
  expandSearchReplacement,
} from '../../search/text';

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
interface FindHit extends Omit<FindSearchMatch, 'anchor' | 'focus'> {
  readonly key: NodeKey;
  readonly match: FindMatch;
  readonly range: Span;
}
type FindController = ReturnType<typeof createFindController>;
const EMPTY_HITS = {
  hits: [] as readonly FindHit[],
  matchList: Object.freeze([] as FindMatch[]),
};
const FIND_CONTROLLERS =
  /*#__PURE__*/
  new WeakMap<PluginHost['stores'], FindController>();
const isTx = (target: Editor | Transaction): target is Transaction =>
  'step' in target && 'start' in target;
const targetOf = (target: Editor | Transaction): Editor =>
  isTx(target) ? editorOf(target) : target;
const normalizeRootKey = (root?: string | null): string | undefined =>
  root && root !== 'main' ? root : undefined;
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
  const nodes = state.doc.nodes(range)[Symbol.iterator]();
  for (let step = nodes.next(); !step.done;) {
    const [key, at, node] = step.value;
    const isBlock = isElementNode(node) && isTextblock(state, node.type);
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
  root?: string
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
    if (!last) {
      roots.set(
        root,
        scanRange(
          state,
          pattern,
          span(0, doc.size(root), root),
          () => undefined,
          nextSeq
        )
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
        hits.push(...scanRange(state, pattern, changed, recall, nextSeq));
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
  const checks = facet(editor, contributionFacet).flatMap(({ id, value }) =>
    id === 'content.non-writable' && typeof value === 'function'
      ? [value as (node: ElementNode) => unknown]
      : []
  );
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
  draw({
    attrs: { 'data-find-match': 'true' },
    tag: 'mark',
  });
const CURRENT =
  /*#__PURE__*/
  draw({
    attrs: { 'data-find-active': 'true', 'data-find-match': 'true' },
    tag: 'mark',
  });
function createFindController(baseEditor: Editor) {
  const store = getPluginStore(
    baseEditor,
    'find'
  ) as unknown as StateStore<FindPluginState>;
  const observers = new Set<() => void>();
  let options = toQuery(store.get('query'), store.get());
  /** Null while the query is new or wrong. */
  let pattern: RegExp | null = null;
  let scan: Scan | null = null;
  let { hits } = EMPTY_HITS;
  let { matchList } = EMPTY_HITS;
  let activeIndex = -1;
  let version = 0;
  let lastError: Error | null = null;
  let seq = 0;

  const notify = () => observers.forEach((refresh) => refresh());
  const scanNow = (state: EditorState, prior: Scan | null = scan): Scan => {
    pattern ??= compilePattern(options);
    return scanDoc(state, pattern, prior, () => (seq += 1));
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
    store.set({
      ...options,
      activeIndex,
      activeMatch: matchList[activeIndex] ?? null,
      count: matchList.length,
      error: lastError,
      version,
    });
  };
  const rescan = (target: Editor, reset: boolean) => {
    if (reset) [pattern, scan] = [null, null];
    if (!options.query) {
      publish([], -1, null, true);
      return;
    }
    try {
      scan = scanNow(target.state);
      const nextHits = hitsOf(scan);
      const last = reset ? -1 : activeIndex;
      const id = hits[last]?.match.id;
      const index = nextHits.findIndex(({ match }) => match.id === id);
      publish(nextHits, index === -1 ? last : index, null, true);
    } catch (error) {
      scan = null;
      const reason = error instanceof Error ? error : new Error(String(error));
      publish([], -1, reason, true);
    }
  };
  const sync = (target: Editor) => {
    if (!options.query || scan?.doc === target.state.doc) return false;
    rescan(target, false);
    return true;
  };
  const hitsFor = (target: Editor) => {
    if (!options.query || lastError) return EMPTY_HITS;
    if (scan?.doc === target.state.doc) return { hits, matchList };
    try {
      const next = hitsOf(scanNow(target.state, scan));
      return { hits: next, matchList: Object.freeze(next.map((h) => h.match)) };
    } catch {
      return EMPTY_HITS;
    }
  };
  const search = (target: Editor, query: string, opts?: FindOptions) => {
    const last = JSON.stringify(options);
    options = toQuery(query, opts);
    rescan(target, JSON.stringify(options) !== last);
    notify();
  };
  const setActiveIndex = (target: Editor, index: number): boolean => {
    sync(target);
    if (!Number.isInteger(index) || index < 0 || index >= matchList.length) {
      return false;
    }
    publish(hits, index, lastError, false);
    notify();
    for (const { id, value } of facet(target, contributionFacet)) {
      if (id === 'dom.revealTarget' && typeof value === 'function') {
        (value as (ed: Editor, range: Span) => void)(
          target,
          matchList[index].range
        );
      }
    }
    return true;
  };
  const applyReplace = (
    target: Editor,
    replacement: string,
    opts: FindReplaceOptions | undefined,
    all: boolean,
    activeTx?: Transaction
  ): number => {
    if (!options.query) return 0;
    let changed = 0;
    let end = 0;
    let endRoot: string | undefined;
    const run = (tx: Transaction) => {
      const liveHits = hitsOf(scanNow(tx.state));
      const current = liveHits[Math.max(0, activeIndex)] ?? liveHits.at(-1);
      if (!current) return;
      for (const hit of all ? [...liveHits].reverse() : [current]) {
        const text = expandSearchReplacement(hit, replacement, {
          ...opts,
          regexp: options.regexp,
        });
        if (
          text === hit.text ||
          !isRangeWritable(target, tx.state, hit.range)
        ) {
          continue;
        }
        const { from, to, root } = ends(hit.range);
        replace(tx, from, to, root, text ? [{ text }] : []);
        end = from + text.length;
        endRoot = normalizeRootKey(root);
        changed += 1;
      }
    };
    if (activeTx) run(activeTx);
    else if (target.updateResult(run, { merge: false }).status === 'refused') {
      return 0;
    }
    if (!activeTx && sync(target)) notify();
    if (!all && matchList.length > 0) {
      const next = changed
        ? matchList.findIndex(({ range }) => {
            const { from, root } = ends(range);
            return normalizeRootKey(root) === endRoot && from >= end;
          })
        : (activeIndex + 1) % matchList.length;
      if (!changed || Math.max(0, next) !== activeIndex) {
        setActiveIndex(target, Math.max(0, next));
      }
    }
    return changed;
  };

  const onCommit = (target: Editor, { before, after }: Receipt) => {
    // An undo of several edits lists no steps, so the documents have to tell.
    if (options.query && before.doc !== after.doc) rescan(target, false);
  };
  return {
    decorate: (
      target: Editor,
      visible: readonly Span[],
      isPainted: boolean
    ): readonly Decoration[] => {
      const current = hitsFor(target);
      if (current.hits.length === 0) return [];
      const activeMatch = current.matchList[activeIndex] ?? null;
      const shown = (
        visible.length > 0 ? visible : [span(0, target.doc.size())]
      ).map(ends);
      const out: Decoration[] = [];
      for (const hit of current.hits) {
        const { from, to, root } = ends(hit.range);
        if (
          !shown.some((v) => v.root === root && to >= v.from && from <= v.to)
        ) {
          continue;
        }
        const isActive = activeMatch === hit.match;
        if (isPainted) {
          out.push({
            highlight: isActive ? CURRENT_HIGHLIGHT : MATCH_HIGHLIGHT,
            key: hit.match.id,
            kind: 'find',
            range: hit.range,
          });
        }
        // The active match is an element everywhere, for what has to find it on the page, such as a scroll to it.
        if (isActive || !isPainted) {
          out.push({
            kind: 'mark',
            range: hit.range,
            spec: isActive ? CURRENT : MATCH,
          });
        }
      }
      return out;
    },
    dispose: () => observers.clear(),
    find: (target: Editor, query: string, opts?: FindOptions) => {
      if (!query) return [];
      let localSeq = 0;
      return hitsOf(
        scanDoc(
          target.state,
          compilePattern(toQuery(query, opts)),
          null,
          () => (localSeq += 1)
        )
      ).map(({ groups, namedGroups, range, text }) => ({
        ...range,
        ...(groups && { groups }),
        ...(namedGroups && { namedGroups }),
        text,
      }));
    },
    getQuery: () => options.query,
    matchAt: (target: Editor, pt: Point): FindMatchLocation | null => {
      const current = hitsFor(target).matchList;
      const ptRoot = normalizeRootKey(pt.root);
      const index = current.findIndex(({ range }) => {
        const { from, to, root } = ends(range);
        return (
          normalizeRootKey(root) === ptRoot && pt.pos >= from && pt.pos <= to
        );
      });
      return index === -1 ? null : { index, match: current[index] };
    },
    matches: (target: Editor, opts?: { root?: string }) => {
      const current = hitsFor(target).matchList;
      if (opts?.root === undefined) return current;
      const wantRoot = normalizeRootKey(opts.root);
      return Object.freeze(
        current.filter(
          (m) => normalizeRootKey(selectionRoot(m.range)) === wantRoot
        )
      );
    },
    move: (target: Editor, delta: -1 | 1) => {
      sync(target);
      if (matchList.length === 0) return;
      setActiveIndex(
        target,
        (activeIndex + delta + matchList.length) % matchList.length
      );
    },
    observe: (target: Editor, refresh: () => void) => {
      observers.add(refresh);
      const stop =
        target === baseEditor
          ? undefined
          : target.subscribe((r) => onCommit(target, r));
      return () => {
        stop?.();
        observers.delete(refresh);
      };
    },
    // A view reads its decorations again after each commit, so this does not ask it to.
    onCommit,
    replace: applyReplace,
    search,
    select: (target: Editor, activeTx?: Transaction) => {
      const active = hitsFor(target).matchList[activeIndex];
      if (!active) return false;
      if (activeTx) {
        select(activeTx, active.range);
        return true;
      }
      return (
        target.updateResult((tx) => select(tx, active.range)).status !==
        'refused'
      );
    },
    setActiveIndex,
  };
}
const controllerFor = (editor: Editor): FindController | undefined =>
  FIND_CONTROLLERS.get(hostOf(editor).stores);
function controller(editor: Editor): FindController {
  const existing = controllerFor(editor);
  if (existing) return existing;
  throw new Error('Find requires an installed FindPlugin controller.');
}
function runReplace(
  target: Editor | Transaction,
  replacement: string,
  opts: FindReplaceOptions | undefined,
  all: boolean
): number {
  const editor = targetOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return controller(editor).replace(
    editor,
    replacement,
    opts,
    all,
    isTx(target) ? target : undefined
  );
}
/** Document-wide search, navigation and replacement with view-local highlights. */
export const FindPlugin = definePlugin<FindPluginOptions>({
  build: ({ options }): FacetNode[] => {
    const nodes: FacetNode[] = [
      provide(pluginStoreFacet, {
        initialState: (): FindPluginState => ({
          activeIndex: -1,
          activeMatch: null,
          count: 0,
          error: null,
          version: 0,
          ...toQuery(options.query ?? '', options),
        }),
        key: 'find',
      }),
      provide(lifecycleFacet, {
        key: 'find',
        mount: ({ editor }) => {
          const ctrl = createFindController(editor);
          const { stores } = hostOf(editor);
          FIND_CONTROLLERS.set(stores, ctrl);
          return () => {
            ctrl.dispose();
            if (FIND_CONTROLLERS.get(stores) === ctrl) {
              FIND_CONTROLLERS.delete(stores);
            }
          };
        },
        onCommit: ({ editor, receipt }) =>
          controllerFor(editor)?.onCommit(editor, receipt),
      }),
      provide(decorationFacet, {
        decorate: ({ editor, scope, visible }) =>
          controllerFor(editor)?.decorate(
            editor,
            visible,
            paintsMatches(scope)
          ) ?? [],
        observe: ({ editor, refresh }) =>
          controllerFor(editor)?.observe(editor, refresh) ?? (() => {}),
        pluginKey: 'find',
      }),
      provide(viewFacet, (mounted) => {
        // The view drew itself before this. Matches it has from then are marks.
        if (
          startPainting(mounted) &&
          controllerFor(mounted.editor)?.matches(mounted.editor).length
        ) {
          mounted.view.decorate();
        }
      }),
    ];
    if (options.component != null) {
      nodes.push(
        provide(componentFacet, { component: options.component, type: 'find' })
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
): FindSearchMatch[] => controller(editor).find(editor, query, opts);
/** Returns the active search query string on `editor`. */
export const findGetQuery = (editor: Editor): string =>
  controller(editor).getQuery();
/** Looks up the find match covering `pt` on `editor`, or `null` when none covers it. */
export const findMatchAt = (
  editor: Editor,
  pt: Point
): FindMatchLocation | null => controller(editor).matchAt(editor, pt);
/** Lists all current search matches on `editor`, optionally filtered to one root. */
export const findGetMatches = (
  editor: Editor,
  opts?: Readonly<{ root?: string }>
): readonly FindMatch[] => controller(editor).matches(editor, opts);
/** Steps the active find match forward (`1`) or backward (`-1`) on `editor`. */
export const findMove = (editor: Editor, delta: -1 | 1): void =>
  controller(editor).move(editor, delta);
/** Executes a document-wide search with `query` and optional matching flags on `editor`. */
export const findSearch = (
  editor: Editor,
  query: string,
  opts?: FindOptions
): void => controller(editor).search(editor, query, opts);
/** Sets the active search match index on `editor` and reveals it when valid. */
export const findSetActiveIndex = (editor: Editor, index: number): boolean =>
  controller(editor).setActiveIndex(editor, index);
/** Replaces the active search match on `target` (editor or active transaction). */
export const findReplace = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): boolean => runReplace(target, replacement, opts, false) > 0;
/** Replaces every search match on `target` and returns the number of replacements applied. */
export const findReplaceAll = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): number => runReplace(target, replacement, opts, true);
/** Selects the active search match range in `target`. */
export const findSelect = (target: Editor | Transaction): boolean =>
  controller(targetOf(target)).select(
    targetOf(target),
    isTx(target) ? target : undefined
  );
/** Updates the active search query on `target` using default search options. */
export const findSetQuery = (target: Editor | Transaction, query: string) =>
  findSearch(targetOf(target), query);
