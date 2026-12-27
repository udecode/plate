import {
  type CapabilitySlot,
  capabilityFacet,
  type Commit,
  commitListener,
  componentFacet,
  contributionFacet,
  decorationFacet,
  type StateStore,
  type Transaction,
  type DocumentValue,
  type ElementNode,
  facet,
  type Step,
  type NodeKey,
  getNodeAt,
  getPluginStore,
  createPortToken,
  HOOK_INTERCEPT_TX,
  lifecycleFacet,
  LockPolicyPort,
  mapPoint,
  definePlugin,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  pathStartsWith,
  type Plugin,
  pluginStoreFacet,
  type Point,
  provide,
  type Range,
  type RootKey,
  nodeFindTextRanges,
  selectionRoot,
  childrenGet,
  getEditableElement,
  nodeKey,
  resolveDOMNode,
  resolveDOMRange,
  revealEditorTarget,
  textDeleteAt,
  textInsert,
  textInsertAt,
  valueGet,
  visibleRect,
  schemaGet,
} from '../../core';
import { comparePoints, pathCompare as comparePaths } from '../../core/clone';
import { getTxScope } from '../../core/scope-coords';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import {
  assertSafeSearchRegex,
  expandSearchReplacement,
  findTextMatches,
  type SearchMatch,
} from '../../search';

const isFindEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

const resolveFindEditor = (target: Editor | Transaction): Editor => {
  if (isFindEditor(target)) return target;
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return editor;
};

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

function normalizeRootKey(root?: RootKey | null): string | undefined {
  return typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;
}

type MatchVisibility =
  | Readonly<{ kind: 'hidden' }>
  | Readonly<{ kind: 'unmeasured' }>
  | Readonly<{ kind: 'visible'; rect: DOMRect }>;

function getLaidOutEditable(editor: Editor) {
  const editable = getEditableElement(editor);
  if (!editable || typeof editable.getBoundingClientRect !== 'function') {
    return null;
  }
  const editableRect = editable.getBoundingClientRect();
  return editableRect.height > 0 ? { editable, editableRect } : null;
}

function readMatchVisibility(
  editor: Editor,
  match: FindMatch,
  options?: Readonly<{ allowClosedDetails?: boolean }>
): MatchVisibility {
  const domRange = resolveDOMRange(editor, match.range) as {
    readonly getBoundingClientRect?: () => DOMRect;
    readonly startContainer?: {
      readonly closest?: (selector: string) => unknown;
      readonly nodeType?: number;
      readonly parentElement?: {
        readonly closest?: (selector: string) => unknown;
      } | null;
    } | null;
  } | null;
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
  const matchRoot = normalizeRootKey(selectionRoot(match.range));
  const viewRoot = normalizeRootKey(editor?.state.root);
  const topNode =
    topIndex === undefined
      ? null
      : matchRoot === viewRoot
        ? (childrenGet(editor, viewRoot)[topIndex] ?? null)
        : matchRoot === undefined
          ? (valueGet(editor).children[topIndex] ?? null)
          : (childrenGet(editor, matchRoot)[topIndex] ?? null);
  const host = topNode
    ? (resolveDOMNode(editor, topNode) as {
        readonly getBoundingClientRect?: () => DOMRect;
      } | null)
    : null;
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
  const laidOut = getLaidOutEditable(editor);
  if (!laidOut) return 0;

  const { editable, editableRect } = laidOut;
  const visibleTop =
    visibleRect(editor, editable)?.top ?? Math.max(0, editableRect.top);
  const firstShown = (
    start: number,
    end: number
  ): readonly [number, MatchVisibility] => {
    for (let index = start; index < end; index += 1) {
      const vis = readMatchVisibility(editor, matches[index]);
      if (vis.kind !== 'hidden') return [index, vis];
    }
    return [end, { kind: 'hidden' }];
  };

  const viewRoot = normalizeRootKey(editor?.state.root);
  const hasCrossRoot = matches.some(
    (m) => normalizeRootKey(selectionRoot(m.range)) !== viewRoot
  );
  if (hasCrossRoot) {
    let fallback = -1;
    for (let index = 0; index < count; index += 1) {
      const vis = readMatchVisibility(editor, matches[index]);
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
  const laidOut = getLaidOutEditable(editor);
  if (!laidOut) return startIndex;
  if (
    readMatchVisibility(editor, matches[startIndex], {
      allowClosedDetails: true,
    }).kind !== 'hidden'
  ) {
    return startIndex;
  }
  for (let step = 1; step < count; step += 1) {
    const candidate = (startIndex + step * delta + count) % count;
    if (
      readMatchVisibility(editor, matches[candidate], {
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
    revealEditorTarget(editor, match.range);
  } catch {
    // Non-mounted or headless editor without DOM reveal.
  }
}

type Query = Required<FindOptions>;
type Hit = {
  range: Range;
  text: string;
  groups?: ReadonlyArray<string | undefined>;
  namedGroups?: Readonly<Record<string, string | undefined>>;
};
type Result = Hit & { key: NodeKey; match: FindMatch };
type Scan = { hits: Result[]; index: number };

const word = String.raw`[\p{L}\p{N}\p{M}_]`;
function pattern(options: Query) {
  const { query, caseSensitive, regexp, wholeWord } = options;
  let flags = caseSensitive ? 'g' : 'gi';
  let source = query;
  if (regexp) {
    // Use the shared pattern safety check before compiling boundary assertions.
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
    const edge = flags.includes('u') ? word : '[a-zA-Z0-9_]';
    // Symbol edges need no boundary on their side of the match.
    source = `(?:(?<!${edge})|(?!${edge}))(?:${source})(?:(?!${edge})|(?<!${
      edge
    }))`;
  }
  return new RegExp(source, flags);
}

function scanBlock(
  editor: Editor,
  block: Descendant,
  rootChildren: readonly Descendant[],
  at: Path | undefined,
  re: RegExp
): Hit[] {
  const matches: RegExpExecArray[] = [];
  const ranges = nodeFindTextRanges(
    at ? { children: rootChildren } : block,
    (text) => {
      const found = [];
      for (const m of text.matchAll(re)) {
        if (!m[0]) continue;
        matches.push(m);
        found.push({ start: m.index, end: m.index + m[0].length });
      }
      return found;
    },
    at ? { at, schema: editor.state.schema } : { schema: editor.state.schema }
  );
  const depth = at?.length ?? 0;
  return ranges.map((range, i) => {
    const m = matches[i];
    const relRange: Range = depth
      ? {
          anchor: { ...range.anchor, path: range.anchor.path.slice(depth) },
          focus: { ...range.focus, path: range.focus.path.slice(depth) },
        }
      : range;
    return {
      range: relRange,
      text: m[0],
      groups: m.slice(1),
      namedGroups: m.groups,
    };
  });
}
function stamp(point: Point, prefix: Path, root: string): Point {
  return Object.freeze({
    offset: point.offset,
    path: Object.freeze([...prefix, ...point.path]),
    ...(root === 'main' ? {} : { root }),
  });
}
function mapped(point: Point, steps: readonly Step[]): Point | null {
  let next: Point | null = point;
  for (const step of steps) {
    next = mapPoint(next, step, next.root);
    if (!next) return null;
  }
  return next;
}
function address(pt: Point) {
  return JSON.stringify([pt.root, pt.path, pt.offset]);
}
function sameRange(a: Range, b: Range) {
  return (
    a.anchor.root === b.anchor.root &&
    !comparePoints(a.anchor, b.anchor) &&
    !comparePoints(a.focus, b.focus)
  );
}
function createController(host: import('../../core').SessionHost) {
  let stop: (() => void) | undefined;
  let options: Query = {
    query: '',
    caseSensitive: false,
    wholeWord: false,
    regexp: false,
  };
  let state: FindPluginState = {
    ...options,
    activeIndex: -1,
    activeMatch: null,
    count: 0,
    version: 0,
    error: null,
  };
  let list: readonly FindMatch[] = Object.freeze([]);
  let current: Scan = { hits: [], index: -1 };
  let hitsByOwner = new Map<NodeKey, Result[]>();
  let cache = new WeakMap<Descendant, Hit[]>();
  let seq = 0;
  // Detached cycles remain searchable, but losing a last visible owner hides its former child root.
  const owned = new Set<string>();
  let transaction: Transaction | undefined;
  let draftSteps: number | undefined;
  let pendingIndex: number | undefined;
  let replaceFrom: { at: Point; steps: number } | undefined;
  let boundStore: StateStore<FindPluginState> | undefined;
  let held = false;
  const observers = new Set<{
    root: string;
    refresh: (opts: { nodeKeys: NodeKey[] | 'all' }) => void;
  }>();
  const bindStore = (store: StateStore<FindPluginState>) => {
    boundStore = store;
    return store;
  };
  const requireStore = (store?: StateStore<FindPluginState>) => {
    const resolved = store ?? boundStore;
    if (!resolved) {
      throw new Error('Find requires an active BaseFindPlugin state store.');
    }
    return resolved;
  };

  function scan(
    editor: Editor,
    doc: DocumentValue,
    steps: readonly Step[],
    reset = false,
    full = false
  ): Scan {
    if (!options.query) return { hits: [], index: -1 };
    const re = pattern(options);
    if (full) cache = new WeakMap();
    const previous = new Map<string, Result>();
    const prior = reset ? [] : current.hits;
    for (const hit of prior) {
      const pt = mapped(hit.range.anchor, steps);
      if (pt) previous.set(address(pt), hit);
    }
    const hits: Result[] = [];
    const roots = doc.roots ?? {};
    const seen = new Set<string>();
    const schema = schemaGet(editor);
    const searchRoot = (root: string) => {
      if (seen.has(root)) return;
      seen.add(root);
      const children =
        root === 'main'
          ? doc.children
          : Object.hasOwn(roots, root)
            ? roots[root]
            : undefined;
      if (!children) return;
      const visit = (node: Descendant, path: Path) => {
        if (isElementNode(node)) {
          if (!schema.isVoid(node.type)) {
            if (
              node.children.some(
                (child) => isElementNode(child) && !schema.isInline(child.type)
              )
            ) {
              node.children.forEach((child, i) => visit(child, [...path, i]));
            } else {
              let local = cache.get(node);
              if (!local) {
                local = scanBlock(
                  editor,
                  node,
                  children,
                  full ? undefined : path,
                  re
                );
                cache.set(node, local);
              }
              for (const hit of local) {
                const anchor = stamp(hit.range.anchor, path, root);
                const focus = stamp(hit.range.focus, path, root);
                const leaf = getNodeAt(children, anchor.path);
                if (!leaf) continue;
                const key: NodeKey | null = transaction
                  ? transaction.key(leaf)
                  : nodeKey(editor, leaf, root);
                if (!key) continue;
                const old = previous.get(address(anchor));
                const range = Object.freeze({ anchor, focus });
                const id =
                  old?.key === key ? old.match.id : `${key}:${(seq += 1)}`;
                const match =
                  old?.match.id === id && sameRange(range, old.range)
                    ? old.match
                    : Object.freeze({ id, range });
                hits.push({ ...hit, range, key, match });
              }
            }
          }
          for (const name of Object.values(node.childRoots ?? {})) {
            if (typeof name === 'string') {
              if (!transaction && (root === 'main' || owned.has(root))) {
                owned.add(name);
              }
              searchRoot(name);
            }
          }
        }
      };
      children.forEach((node, i) => visit(node, [i]));
    };
    searchRoot('main');
    const detached = Object.keys(roots)
      .filter((name) => !seen.has(name) && !owned.has(name))
      .sort();
    if (detached.length) {
      const owners = new Map<string, string>();
      const collect = (nodes: readonly Descendant[], root: string) => {
        for (const node of nodes) {
          if (!isElementNode(node)) continue;
          for (const name of Object.values(node.childRoots ?? {})) {
            if (typeof name === 'string' && !owners.has(name)) {
              owners.set(name, root);
            }
          }
          collect(node.children, root);
        }
      };
      for (const root of detached) {
        if (Object.hasOwn(roots, root)) collect(roots[root], root);
      }
      for (const root of detached) {
        const path = new Set<string>();
        let name = root;
        while (owners.has(name) && !path.has(name)) {
          path.add(name);
          name = owners.get(name) ?? name;
        }
        searchRoot(name);
        searchRoot(root);
      }
    }
    if (!hits.length) return { hits, index: -1 };
    if (reset) {
      return {
        hits,
        index: pickFirstVisibleMatchBelowViewportTop(
          editor,
          hits.map((hit) => hit.match)
        ),
      };
    }
    const last = prior[current.index];
    const anchor = replaceFrom
      ? mapped(replaceFrom.at, steps.slice(replaceFrom.steps))
      : last && mapped(last.range.anchor, steps);
    let index = anchor
      ? hits.findIndex(
          (hit) =>
            hit.range.anchor.root === anchor.root &&
            comparePoints(hit.range.focus, anchor) > 0
        )
      : -1;
    const exact =
      anchor &&
      hits.findIndex(
        (hit) =>
          hit.range.anchor.root === anchor.root &&
          !comparePoints(hit.range.anchor, anchor)
      );
    if (typeof exact === 'number' && exact >= 0) index = exact;
    if (
      index < 0 ||
      (anchor && hits[index]?.range.anchor.path[0] !== anchor.path[0])
    ) {
      const byId = new Map(hits.map((hit, i) => [hit.match.id, i]));
      for (let i = current.index + 1; i < prior.length; i++) {
        const next = byId.get(prior[i].match.id);
        if (next !== undefined) {
          index = next;
          break;
        }
      }
    }
    return { hits, index: Math.max(index, 0) };
  }

  function publish(
    store: StateStore<FindPluginState>,
    next: Scan,
    error: Error | null = null,
    reset = false
  ) {
    const before = current;
    const changed =
      reset ||
      state.error !== error ||
      before.hits.length !== next.hits.length ||
      next.hits.some(
        (h, i) =>
          h.match !== before.hits[i].match || h.text !== before.hits[i].text
      );
    if (changed) {
      list = Object.freeze(next.hits.map((hit) => hit.match));
      const grouped = new Map<NodeKey, Result[]>();
      for (const hit of next.hits) {
        let bucket = grouped.get(hit.key);
        if (!bucket) {
          bucket = [];
          grouped.set(hit.key, bucket);
        }
        bucket.push(hit);
      }
      hitsByOwner = grouped;
    }
    current = next;
    const activeMatch = list[next.index] ?? null;
    const moved = state.activeMatch !== activeMatch;
    state = {
      ...options,
      count: list.length,
      error,
      activeIndex: next.index,
      activeMatch,
      version: state.version + Number(changed),
    };
    if (transaction) held ||= changed || moved;
    else if (held || changed || moved) {
      const all = held;
      held = false;
      for (const observer of observers) {
        if (all) {
          observer.refresh({ nodeKeys: 'all' });
          continue;
        }
        if (moved && !changed) {
          const keys: NodeKey[] = [];
          const prevHit = before.hits[before.index];
          const nextHit = next.hits[next.index];
          if (
            prevHit &&
            (prevHit.range.anchor.root ?? 'main') === observer.root
          ) {
            keys.push(prevHit.key);
          }
          if (
            nextHit &&
            (nextHit.range.anchor.root ?? 'main') === observer.root &&
            nextHit.key !== prevHit?.key
          ) {
            keys.push(nextHit.key);
          }
          if (keys.length) observer.refresh({ nodeKeys: keys });
          continue;
        }
        const paint = (snap: Scan) => {
          const keys = new Map<NodeKey, string>();
          snap.hits.forEach(({ range, match, text, key }, i) => {
            if ((range.anchor.root ?? 'main') !== observer.root) return;
            keys.set(
              key,
              (keys.get(key) ?? '') +
                JSON.stringify([
                  match.id,
                  range.anchor.offset,
                  range.focus.offset,
                  text,
                  snap.index === i,
                ])
            );
          });
          return keys;
        };
        const old = paint(before);
        const now = paint(next);
        const keys = [...new Set([...old.keys(), ...now.keys()])].filter(
          (key) => now.get(key) !== old.get(key)
        );
        if (keys.length) observer.refresh({ nodeKeys: keys });
      }
    }
    if (
      changed ||
      moved ||
      (Object.keys(state) as Array<keyof FindPluginState>).some(
        (k) => k !== 'activeMatch' && store.get(k) !== state[k]
      )
    ) {
      store.set(state);
    }
  }

  function rescan(
    editor: Editor,
    store: StateStore<FindPluginState>,
    steps: readonly Step[],
    reset = false,
    retry = false
  ) {
    const doc = transaction?.getValue() ?? valueGet(editor);
    let next: Scan;
    try {
      try {
        next = scan(
          editor,
          doc,
          steps,
          reset,
          steps.filter((step) => step.kind === 'spliceText').length > 1
        );
      } catch (error) {
        if (!retry) throw error;
        next = scan(editor, doc, steps, reset, true);
      }
    } catch (error) {
      cache = new WeakMap();
      publish(
        store,
        { hits: [], index: -1 },
        error instanceof Error ? error : new Error(String(error))
      );
      return;
    }
    if (pendingIndex !== undefined && next.hits.length) {
      next.index = pendingIndex % next.hits.length;
    }
    pendingIndex = undefined;
    publish(store, next, null, reset);
  }
  function search(
    editor: Editor,
    store: StateStore<FindPluginState>,
    query: string,
    opts?: FindOptions
  ) {
    // Kit reconfiguration bypasses plugin commit hooks.
    const owner = (host.getEditor?.() as Editor | undefined) ?? editor;
    stop ??= owner.subscribeCommit((commit) => {
      if (commit.kitChanged && options.query) {
        cache = new WeakMap();
        rescan(owner, store, []);
      }
    });
    const next = {
      query,
      caseSensitive: Boolean(opts?.caseSensitive),
      wholeWord: Boolean(opts?.wholeWord),
      regexp: Boolean(opts?.regexp),
    };
    const reset = (Object.keys(next) as Array<keyof Query>).some(
      (key) => options[key] !== next[key]
    );
    if (reset) {
      options = next;
      cache = new WeakMap();
    }
    const steps = transaction?.steps ?? [];
    if (!reset && !state.error && !steps.length && draftSteps === undefined) {
      publish(store, current);
      return;
    }
    draftSteps = steps.length || undefined;
    rescan(editor, store, steps, reset);
  }
  function choose(store: StateStore<FindPluginState>, index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= list.length) {
      return false;
    }
    if (transaction?.steps.length && index !== current.index) {
      pendingIndex = index;
    }
    publish(store, { ...current, index }, state.error);
    return true;
  }
  function draft(
    editor: Editor,
    store: StateStore<FindPluginState>,
    tx: Transaction
  ) {
    if ((draftSteps !== undefined && !tx.steps.length) || state.error) {
      draftSteps = undefined;
      rescan(editor, store, [], false);
    }
    return tx.steps.length
      ? scan(editor, tx.getValue(), tx.steps.slice(draftSteps ?? 0))
      : current;
  }
  function replace(
    editor: Editor,
    store: StateStore<FindPluginState>,
    replacement: string,
    opts: FindReplaceOptions | undefined,
    all: boolean
  ) {
    let changed = 0;
    editor.tx(
      (viewTx) => {
        const tx = transaction ?? viewTx;
        const snap = draft(editor, store, tx);
        const active = snap.hits[snap.index];
        if (!active) return;
        const targets = all ? snap.hits.toReversed() : [active];
        for (const hit of targets) {
          const { anchor, focus } = hit.range;
          const text = expandSearchReplacement(hit, replacement, {
            ...opts,
            regexp: options.regexp,
          });
          if (text === hit.text || !writable(editor, tx, hit.range)) continue;
          if (pathEquals(anchor.path, focus.path)) {
            textDeleteAt(
              tx,
              { offset: anchor.offset, path: anchor.path },
              focus.offset - anchor.offset,
              anchor.root
            );
            if (text) {
              textInsertAt(
                tx,
                { offset: anchor.offset, path: anchor.path },
                text,
                anchor.root
              );
            }
          } else {
            textInsert(tx, text, { at: hit.range, root: anchor.root });
          }
          changed += 1;
          if (!all) {
            replaceFrom = {
              at: { ...anchor, offset: anchor.offset + text.length },
              steps: tx.steps.length,
            };
          }
        }
        if (!changed && !all) {
          choose(store, (snap.index + 1) % snap.hits.length);
        }
      },
      { merge: false, origin: 'find:replace' }
    );
    return changed;
  }
  return {
    bindStore,
    dispose: () => {
      stop?.();
      stop = undefined;
      boundStore = undefined;
    },
    api(editor: Editor, store?: StateStore<FindPluginState>) {
      const resolvedStore = bindStore(
        store ?? getPluginStore<FindPluginState>(editor, 'find')
      );
      return {
        find: (query: string, opts?: FindOptions) => {
          const doc = valueGet(editor);
          return Object.entries({ main: doc.children, ...doc.roots }).flatMap(
            ([root, nodes]) =>
              findTextMatches(nodes, query, opts).map((hit) => ({
                text: hit.text,
                anchor: stamp(hit.anchor, [], root),
                focus: stamp(hit.focus, [], root),
              }))
          );
        },
        getQuery: () => options.query,
        matchAt: (point: Point): FindMatchLocation | null => {
          const index = list.findIndex(
            ({ range }) =>
              range.anchor.root === normalizeRootKey(point.root) &&
              comparePoints(point, range.anchor) >= 0 &&
              comparePoints(point, range.focus) <= 0
          );
          return index === -1 ? null : { index, match: list[index] };
        },
        matches: (opts?: { root?: RootKey }) =>
          opts?.root === undefined
            ? list
            : Object.freeze(
                list.filter(
                  (hit) => hit.range.anchor.root === normalizeRootKey(opts.root)
                )
              ),
        move: (delta: -1 | 1) => {
          if (!list.length) return;
          const index = (current.index + delta + list.length) % list.length;
          choose(
            requireStore(resolvedStore),
            skipHiddenMatchIndex(editor, list, index, delta)
          );
          revealActiveMatch(editor, state.activeMatch);
        },
        search: (query: string, opts?: FindOptions) =>
          search(editor, requireStore(resolvedStore), query, opts),
        setActiveIndex: (index: number) => {
          const ok = choose(requireStore(resolvedStore), index);
          if (ok) revealActiveMatch(editor, state.activeMatch);
          return ok;
        },
      };
    },
    commands(editor: Editor, store?: StateStore<FindPluginState>) {
      const resolvedStore = bindStore(
        store ?? getPluginStore<FindPluginState>(editor, 'find')
      );
      return {
        replace: (replacement: string, opts?: FindReplaceOptions) =>
          replace(
            editor,
            requireStore(resolvedStore),
            replacement,
            opts,
            false
          ) > 0,
        replaceAll: (replacement: string, opts?: FindReplaceOptions) =>
          replace(editor, requireStore(resolvedStore), replacement, opts, true),
        select: () => {
          let selected = false;
          editor.tx((tx) => {
            const snap = draft(editor, requireStore(resolvedStore), tx);
            const hit = snap.hits[snap.index];
            if (!hit) return;
            tx.setSelection({
              ...hit.range,
              kind: 'text',
              root: selectionRoot(hit.range) ?? 'main',
            });
            selected = true;
          });
          return selected;
        },
        setQuery: (query: string) =>
          search(editor, requireStore(resolvedStore), query),
      };
    },
    interceptTx(this: void, tx: Transaction, next: () => void) {
      transaction = tx;
      try {
        next();
      } catch (error) {
        pendingIndex = undefined;
        replaceFrom = undefined;
        throw error;
      } finally {
        transaction = undefined;
      }
    },
    commit(editor: Editor, store: StateStore<FindPluginState>, commit: Commit) {
      if (
        (options.query && commit.docChanged) ||
        draftSteps !== undefined ||
        held
      ) {
        const steps = commit.steps.slice(draftSteps ?? 0);
        draftSteps = undefined;
        rescan(editor, store, steps, false, true);
      }
      replaceFrom = undefined;
    },
    observe(
      editor: Editor,
      refresh: (opts: { nodeKeys: NodeKey[] | 'all' }) => void
    ) {
      const observer = { root: editor.state.root ?? 'main', refresh };
      observers.add(observer);
      return () => {
        observers.delete(observer);
      };
    },
    read(editor: Editor, [node, path]: readonly [Descendant, Path]) {
      if (!isTextNode(node) || !hitsByOwner.size) return [];
      const key = nodeKey(editor, node);
      if (!key) return [];
      const ownedHits = hitsByOwner.get(key);
      if (!ownedHits?.length) return [];
      const root = normalizeRootKey(editor.state.root);
      const out: Array<{
        readonly attributes: Readonly<Record<string, string>>;
        readonly key: string;
        readonly range: Range;
      }> = [];
      for (const { match, range } of ownedHits) {
        if (
          range.anchor.root !== root ||
          !pathEquals(path, range.anchor.path)
        ) {
          continue;
        }
        out.push({
          attributes: {
            ...(state.activeMatch === match ? { 'data-find-active': '' } : {}),
            'data-find-id': match.id,
            'data-find-match': '',
          },
          key: match.id,
          range,
        });
      }
      return out;
    },
    readHighlights(editor: Editor, rootArg?: string) {
      if (!current.hits.length) return [];
      const root = normalizeRootKey(rootArg ?? editor.state.root);
      const out: Array<{
        readonly anchor: Point;
        readonly focus: Point;
        readonly name: string;
        readonly priority?: number;
      }> = [];
      for (const { match, range } of current.hits) {
        if (range.anchor.root !== root) continue;
        const active = state.activeMatch === match;
        out.push({
          anchor: range.anchor,
          focus: range.focus,
          name: active ? 'editor-search-current' : 'editor-search',
          ...(active ? { priority: 1 } : {}),
        });
      }
      return out;
    },
  };
}

function writable(editor: Editor, tx: Transaction, { anchor, focus }: Range) {
  if (editor.getPort(LockPolicyPort)?.isPathLocked(anchor.path, anchor.root)) {
    return false;
  }
  const checks = facet(editor, contributionFacet)
    .filter(
      (item) =>
        item.id === 'content.non-writable' && typeof item.value === 'function'
    )
    .map((item) => item.value as (node: ElementNode) => unknown);
  const nodes = tx.children(anchor.root ?? 'main');
  function visit(node: Descendant, path: Path): boolean {
    if (
      comparePaths(path, focus.path) > 0 ||
      (comparePaths(path, anchor.path) < 0 &&
        !pathStartsWith(anchor.path, path))
    ) {
      return true;
    }
    if (
      Array.isArray(node.authored) &&
      node.authored.some((mark) => mark.kind === 'delete')
    ) {
      return false;
    }
    if (isElementNode(node)) {
      for (const check of checks) {
        if (check(node)) {
          return false;
        }
      }
      return node.children.every((child, i) => visit(child, [...path, i]));
    }
    return true;
  }
  return visit(nodes[anchor.path[0]], [anchor.path[0]]);
}

const port =
  /*#__PURE__*/
  createPortToken<ReturnType<typeof createController>>('find');
function controller(editor: Editor) {
  const instance = editor.getPort(port);
  if (!instance) {
    throw new Error('Find requires an installed search controller.');
  }
  return instance;
}
const capability: CapabilitySlot = {
  id: port.id,
  hookMask: HOOK_INTERCEPT_TX,
  createSessionState(host) {
    const instance = createController(host);
    host.registerPort(port, instance);
    return {
      state: instance,
      interceptTx: instance.interceptTx,
      onDestroy: instance.dispose,
      onDetach: instance.dispose,
    };
  },
};

/** Document-wide search, navigation and replacement with view-local highlights. */
export const FindPlugin = definePlugin<FindPluginOptions>({
  build: ({ options }) => {
    const plugins: Plugin[] = [
      provide(capabilityFacet, capability),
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
          editor
            .getPort(port)
            ?.bindStore(getPluginStore<FindPluginState>(editor, 'find'));
        },
      }),
      provide(commitListener, ({ commit, editor }) => {
        const ctrl = editor.getPort(port);
        if (!ctrl) return;
        const store = getPluginStore<FindPluginState>(editor, 'find');
        ctrl.bindStore(store);
        ctrl.commit(editor, store, commit);
      }),
      provide(decorationFacet, {
        decorate: {
          highlights: ({ editor, root }: { editor: Editor; root?: string }) =>
            editor.getPort(port)?.readHighlights(editor, root) ?? [],
          observe: ({
            editor,
            refresh,
          }: {
            editor: Editor;
            refresh: (opts: { nodeKeys: NodeKey[] | 'all' }) => void;
          }) => controller(editor).observe(editor, refresh),
          read: ({
            editor,
            entry,
          }: {
            editor: Editor;
            entry: readonly [Descendant, Path];
          }) => editor.getPort(port)?.read(editor, entry) ?? [],
          static: false,
        },
        pluginKey: 'find',
      }),
    ];
    if (options.component != null) {
      plugins.push(
        provide(componentFacet, {
          component: options.component,
          pluginKey: 'find',
          type: 'find',
        })
      );
    }
    return plugins;
  },
  key: 'find',
  options: DEFAULT_FIND_OPTIONS,
});

/** Runs a stateless text match scan across every root in `editor` without mutating search state. */
export const findMatches = (
  editor: Editor,
  query: string,
  opts?: FindOptions
): SearchMatch[] => controller(editor).api(editor).find(query, opts);

/** Returns the active search query string on `editor`. */
export const findGetQuery = (editor: Editor): string =>
  controller(editor).api(editor).getQuery();

/** Looks up the find match covering `point` on `editor`, or `null` when none covers it. */
export const findMatchAt = (
  editor: Editor,
  point: Point
): FindMatchLocation | null => controller(editor).api(editor).matchAt(point);

/** Lists all current search matches on `editor`, optionally filtered to one root. */
export const findGetMatches = (
  editor: Editor,
  opts?: Readonly<{ root?: RootKey }>
): readonly FindMatch[] => controller(editor).api(editor).matches(opts);

/** Steps the active find match forward (`1`) or backward (`-1`) on `editor`. */
export const findMove = (editor: Editor, delta: -1 | 1): void => {
  controller(editor).api(editor).move(delta);
};

/** Executes a document-wide search with `query` and optional matching flags on `editor`. */
export const findSearch = (
  editor: Editor,
  query: string,
  opts?: FindOptions
): void => {
  controller(editor).api(editor).search(query, opts);
};

/** Sets the active search match index on `editor` and reveals it when valid. */
export const findSetActiveIndex = (editor: Editor, index: number): boolean =>
  controller(editor).api(editor).setActiveIndex(index);

/** Replaces the active search match on `target` (editor or active transaction). */
export const findReplace = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): boolean => {
  const editor = resolveFindEditor(target);
  if (!('steps' in target) && editor.state.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return controller(editor).commands(editor).replace(replacement, opts);
};

/** Replaces every search match on `target` and returns the number of replacements applied. */
export const findReplaceAll = (
  target: Editor | Transaction,
  replacement: string,
  opts?: FindReplaceOptions
): number => {
  const editor = resolveFindEditor(target);
  if (!('steps' in target) && editor.state.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return controller(editor).commands(editor).replaceAll(replacement, opts);
};

/** Selects the active search match range in `target`. */
export const findSelect = (target: Editor | Transaction): boolean => {
  const editor = resolveFindEditor(target);
  return controller(editor).commands(editor).select();
};

/** Updates the active search query on `target` using default search options. */
export const findSetQuery = (
  target: Editor | Transaction,
  query: string
): void => {
  const editor = resolveFindEditor(target);
  controller(editor).commands(editor).setQuery(query);
};

export * from '../../search';
