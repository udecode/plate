import type { ChunkedList } from '../chunk-list';
import { sameValue } from '../clone';
import type { Command } from '../command';
import { EDITOR_INTERNALS, resultSessions } from '../commit-pipeline';
import { getEditorHistoryCoordinator } from '../editor';
import type { Editor, EditorUpdateResult } from '../editor-types';
import type { Plugin } from '../facet';
import {
  keymapFacet,
  type KeymapEntry,
  type PluginShortcutSpec,
  schemaFacet,
} from '../facets';
import { historyBlocked } from '../history-effects';
import { setPlugins } from '../plugin';
import * as U from '../plugin-utils';
import { countWork, ReactInputPort } from '../ports';
import { type Reader, readStateOf } from '../read-state';
import type { SchemaIdentity } from '../schema';
import { normalizeMappedRoot as normRoot } from '../step-mapping';
import { isPlainRecord } from '../step-validate';
import {
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
  writableSurface,
} from '../surface-runtime';
import * as TP from '../transfer-plan';
import { getTxDraft, TX_DRAFT } from '../tx-internal';
import type { Transaction } from '../tx-types';
import * as T from '../types';
import { nodesEntries, selectionGet, valueGet } from './nodes';

export { historyRegister, runHistoryMeta } from '../history-effects';

type Ed = Editor;
const dead = (rt: EditorSurfaceRuntime | null | undefined) =>
  Boolean(rt && (rt.isDead ? rt.isDead() : rt.isDestroyed()));
type R = Reader;
type Tx = Transaction;
type Rec = Record<string, unknown>;
type KeySpec = string | { readonly key: string };
type CacheEntry = readonly [number, number, unknown, unknown];
type ArgCache = [
  WeakMap<object, CacheEntry>,
  Map<unknown, CacheEntry>,
  number,
  number,
];
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- dynamic plugin options bag default
type DynOpts = Readonly<Record<string, any>>;
type Shortcut = Omit<PluginShortcutSpec, 'keys'> & {
  readonly keys?: string | readonly string[];
};
const { isArray } = Array;
const { entries, freeze, hasOwn, keys } = Object;
const NOOP = () => {};
const INDEX_CACHES = new WeakMap<
  EditorSurfaceRuntime,
  WeakMap<object, Map<object, ArgCache>>
>();
const historyOf = (e: Ed, rt = getSurfaceRuntime(e)) =>
  getEditorHistoryCoordinator(e) ?? rt?.getHistoryPort();

/** Runs a dry-run transaction against `editor` and discards all writes. */
export function canUpdate<X>(
  ed: R,
  fn: (tx: Tx) => X
): [X] extends [void] ? T.Commit | boolean | null : X {
  const rt = getSurfaceRuntime(ed);
  const t = EDITOR_INTERNALS.has(ed as Ed) ? (ed as Ed) : rt?.getEditor();
  const c = t ? EDITOR_INTERNALS.get(t) : undefined;
  if (!t || !c || dead(rt)) {
    throw new Error('Cannot read a destroyed editor');
  }
  return c.runReadTransaction(t, fn) as [X] extends [void]
    ? T.Commit | boolean | null
    : X;
}
/** Dry-runs a command on `editor` and returns true when it succeeds without refusal. */
export function canCommand<In, Out>(
  e: Ed,
  cmd: Command<In, Out>,
  ...input: [In] extends [void]
    ? []
    : undefined extends In
      ? [input?: In]
      : [input: In]
): boolean {
  if (!writableSurface(e)) return false;
  let ok = false;
  const c = canUpdate(e, (tx) => {
    ok =
      (tx.run as (c: Command<In, Out>, i?: In) => Out)(cmd, input[0]) !== false;
  });
  return Boolean(ok && c !== null);
}
/** Runs an update transaction on `editor` and returns an `EditorUpdateResult`. */
export function updateResult<X = void>(
  e: Ed,
  metaOrFn: T.CommitMeta | ((tx: Tx) => X),
  maybeFn?: (tx: Tx) => X
): EditorUpdateResult<X> {
  const rt = getSurfaceRuntime(e);
  if (!rt || rt.isWriteBlocked()) {
    return {
      reason: !rt || dead(rt) ? 'destroyed' : 'read-only',
      status: 'refused',
    };
  }
  const run = U.isFunction(metaOrFn) ? metaOrFn : maybeFn;
  if (!run) return { reason: 'policy', status: 'refused' };
  let val!: X;
  const s = rt.getSession();
  const nested = resultSessions.has(s);
  resultSessions.add(s);
  const wrap = (tx: Tx) => {
    val = run(tx);
  };
  let commit: unknown = null;
  try {
    commit = U.isFunction(metaOrFn) ? e.update(wrap) : e.update(metaOrFn, wrap);
  } finally {
    if (!nested) resultSessions.delete(s);
  }
  if (commit != null) return { status: 'committed', value: val };
  const refusal = rt.getLastRefusal?.();
  return {
    ...(refusal !== undefined ? { refusal } : {}),
    status: refusal !== undefined ? 'refused' : 'unchanged',
    value: val,
  };
}
/** Returns the most recent committed transaction on `editor`, or `null`. */
export const lastCommitGet = (e: Ed): T.Commit | null =>
  getSurfaceRuntime(e)?.getLastCommit() ?? null;
/** Returns true when `editor` is backed by a projected view or lens. */
export const isEditorProjected = (e: Ed): boolean =>
  Boolean(getSurfaceRuntime(e)?.isProjected() ?? readStateOf(e).isProjected);
/** Returns a persisted document envelope `{ document, schema, selection? }` for `editor`. */
export const persistedGet = (
  e: Ed,
  o?: { readonly selection?: boolean }
): {
  readonly document: T.DocumentValue & {
    readonly children: ReadonlyArray<
      T.ElementNode & { readonly children: readonly any[] }
    >;
  };
  readonly schema: SchemaIdentity;
  readonly selection?: T.Selection | null;
} => ({
  document: valueGet(e),
  schema: e.state.schema.identity(),
  ...(o?.selection ? { selection: selectionGet(e) } : {}),
});
/** Returns the underlying main-root `ChunkedList` when available on `editor`. */
export const chunksGet = (
  e: Ed,
  root?: string
): ChunkedList<T.Descendant> | null =>
  readStateOf(e).getChunks?.(root === 'main' ? undefined : root) ?? null;
/** Reads a memoized derived index value from `editor`. */
export function indexGet<X>(
  e: Ed,
  idx: {
    readonly compute?: (ctx: Ed, arg?: any) => X;
    readonly equals?: (a: X, b: X) => boolean;
  },
  arg?: unknown
): X {
  if (!U.isFunction(idx?.compute)) return undefined as X;
  const rt = getSurfaceRuntime(e);
  if (!rt) return idx.compute(e, arg);
  const s = rt.getSession();
  const bySess = U.getOrInit(
    U.getOrInit(INDEX_CACHES, rt, () => new WeakMap()),
    s,
    () => new Map()
  );
  const a = U.getOrInit(bySess, idx, (): ArgCache => [
    new WeakMap(),
    new Map(),
    s.version,
    s.readEpoch,
  ]);
  const isWk = U.isObj(arg) || U.isFunction(arg);
  const prev = isWk ? a[0].get(arg) : a[1].get(arg);
  const pv = rt.isProjected() ? rt.getProjectedRead() : undefined;
  if (
    prev &&
    prev[0] === s.version &&
    prev[1] === s.readEpoch &&
    (!pv || prev[2] === pv)
  ) {
    return prev[3] as X;
  }
  if (a[2] !== s.version || a[3] !== s.readEpoch) {
    a[1].clear();
    a[2] = s.version;
    a[3] = s.readEpoch;
  }
  const next = idx.compute(e, arg);
  const val =
    prev && U.isFunction(idx.equals) && idx.equals(prev[3] as X, next)
      ? (prev[3] as X)
      : next;
  if (!isWk && !a[1].has(arg) && a[1].size >= 256) {
    a[1].delete(a[1].keys().next().value);
  }
  const entry = [s.version, s.readEpoch, pv, val] as const;
  if (isWk) a[0].set(arg, entry);
  else a[1].set(arg, entry);
  return val;
}
/** Finds the unique node holding `property === value` on an editor or transaction. */
export function uniqueHolder(
  r: R,
  prop: string,
  val: unknown,
  o?: { readonly root?: string }
): Readonly<{ key: T.NodeKey; path: T.Path; root: string }> | null {
  if (val === undefined) return null;
  const rootsFor = (all: Readonly<Rec>) =>
    o?.root !== undefined ? [normRoot(o.root)] : [undefined, ...keys(all)];
  const hit = (key: T.NodeKey, path: T.Path, root: string) =>
    freeze({ key, path, root });
  if (TX_DRAFT in r) {
    const tx = r as unknown as Tx;
    const d = getTxDraft(tx);
    for (const rt of rootsFor(d.curValue.roots ?? {})) {
      const root = rt ?? 'main';
      for (const [n, path] of nodesEntries(tx, { root })) {
        if (
          T.isElementNode(n) &&
          hasOwn(n, prop) &&
          sameValue((n as Rec)[prop], val)
        ) {
          return hit(
            d.params.getNodeKey?.(n) ?? (U.isString(n.id) ? n.id : ''),
            path,
            root
          );
        }
      }
    }
    return null;
  }
  countWork('unique.holderQuery');
  const ed = r as Ed;
  const rt = getSurfaceRuntime(ed);
  const lookup = TP.getSurfaceNodeLookup(ed);
  if (!rt || !lookup || dead(rt)) return null;
  const s = rt.getSession();
  for (const rn of rootsFor(rt.getProjectedRead().roots)) {
    const root = rn ?? 'main';
    const map = lookup.getPropMap(root, s, prop);
    let m = map.get(val);
    if (!m && U.isObj(val)) {
      for (const [k, e] of map) {
        if (sameValue(k, val)) {
          m = e;
          break;
        }
      }
    }
    if (m) return hit(s.getNodeKey(m[0]), m[1], root);
  }
  return null;
}
/** Evaluates whether a node or text transfer plan is admitted by `editor`. */
export const transferCheck = (
  e: Ed,
  input?: unknown,
  o?: { readonly intent?: 'copy' | 'move' }
): {
  readonly admitted: boolean;
  readonly reason?: string;
  readonly to?: unknown;
} => {
  const rt = writableSurface(e);
  if (!rt) return { admitted: false, reason: 'read-only-target' };
  if (input == null) return { admitted: true };
  for (const a of TP.collectContributions<any>(e, 'transfer.accept')) {
    const res = U.isFunction(a?.check) ? a.check(e, input, o) : undefined;
    if (res !== undefined) return res;
  }
  const p = TP.evaluateTransferPlan(rt, e, input, o?.intent);
  return p.admitted
    ? { admitted: true, to: p.text ? { point: p.text.point } : p.targetEdge }
    : { admitted: false, reason: p.reason };
};
/** Resolves the draggable/transferable node keys for `options` (or selection) in `editor`. */
export const transferNodes = (e: Ed, o?: Rec): readonly T.NodeKey[] => {
  let ks = TP.resolveTransferNodes(e, o);
  for (const a of TP.collectContributions<any>(e, 'transfer.accept')) {
    const next = U.isFunction(a?.nodes) ? a.nodes(e, o, ks) : null;
    if (isArray(next)) ks = next;
  }
  return ks;
};
/** Returns true when a history controller is active on `editor`. */
export const hasHistory = (e: Ed): boolean => Boolean(historyOf(e));
const canReplay = (e: Ed, k: 'canRedo' | 'canUndo') => {
  const rt = writableSurface(e);
  return Boolean(rt && historyOf(e, rt)?.[k]?.());
};
const replay = (
  e: Ed,
  dir: 'redo' | 'undo',
  o?: Readonly<Rec>
): T.HistoryResult => {
  const rt = writableSurface(e);
  if (!rt) return historyBlocked(getSurfaceRuntime(e));
  const c = o === undefined && getEditorHistoryCoordinator(e);
  if (c) return c[dir]() as T.HistoryResult;
  const p = rt.getHistoryPort();
  return (
    p?.[`${dir}Result`]?.(o) ?? { status: p?.[dir](o) ? 'applied' : 'empty' }
  );
};
/** Returns true when `editor` has an undo entry available. */
export const canUndo = (e: Ed): boolean => canReplay(e, 'canUndo');
/** Returns true when `editor` has a redo entry available. */
export const canRedo = (e: Ed): boolean => canReplay(e, 'canRedo');
/** Returns the pending async history replay direction (`'undo' | 'redo' | null`). */
export const historyPending = (e: Ed): 'redo' | 'undo' | null =>
  historyOf(e)?.pending?.() ?? null;
const noHistoryPending = (): 'redo' | 'undo' | null => null;
const EMPTY_HISTORY_SNAPSHOT: T.HistoryReadSnapshot = {
  pending: noHistoryPending,
  redos: [],
  undos: [],
};
/** Returns the history snapshot for `editor`. */
export const historySnapshot = (e: Ed): T.HistoryReadSnapshot => {
  const port = getSurfaceRuntime(e)?.getHistoryPort();
  return (
    port?.getSnapshot?.() ??
    (port?.pending
      ? { pending: port.pending, redos: [], undos: [] }
      : EMPTY_HISTORY_SNAPSHOT)
  );
};
/** Runs undo on `editor`. */
export const undo = (e: Ed, o?: Readonly<Rec>): T.HistoryResult =>
  replay(e, 'undo', o);
/** Runs redo on `editor`. */
export const redo = (e: Ed, o?: Readonly<Rec>): T.HistoryResult =>
  replay(e, 'redo', o);
/** Reconfigures an installed plugin compartment or replaces plugins on `editor`. */
export const reconfigurePlugins = (
  e: Ed,
  slotOrPlugins: unknown,
  next?: unknown
): void => {
  if (!writableSurface(e)) return;
  if (isArray(slotOrPlugins) && next === undefined) {
    setPlugins(e, slotOrPlugins as readonly Plugin[]);
    return;
  }
  const slot = U.isString(slotOrPlugins)
    ? slotOrPlugins
    : U.isObj(slotOrPlugins) && U.isString(slotOrPlugins.key)
      ? slotOrPlugins.key
      : '';
  if (!slot || next === undefined) return;
  const target = slot.startsWith('compartment:') ? slot : `compartment:${slot}`;
  const rep =
    U.isObj(slotOrPlugins) && U.isFunction(slotOrPlugins.of)
      ? (slotOrPlugins.of as (v: unknown) => Plugin)(next)
      : (next as Plugin);
  let found = false;
  const updated = e.state.plugins.rawPlugins.map((p: Plugin) => {
    const k = U.isObj(p) && U.isString(p.key) ? p.key : undefined;
    if (k === target || k === slot) {
      found = true;
      return rep;
    }
    return p;
  });
  setPlugins(e, found ? updated : [...updated, rep]);
};
const pluginsOf = (r: R) =>
  TX_DRAFT in r
    ? getTxDraft(r as unknown as Tx)?.params.plugins
    : readStateOf(r).plugins;
const keyOf = (k: KeySpec) =>
  U.isString(k) ? k : U.isObj(k) && U.isString(k.key) ? k.key : '';
/** Returns true when a plugin key or handle is installed on `reader`'s editor. */
export const hasPlugin = (r: R, k: KeySpec): boolean =>
  Boolean(keyOf(k) && pluginsOf(r)?.pluginKeys.has(keyOf(k)));
/** Returns the merged options for an installed plugin on `reader`, if any. */
export const pluginOptions = <TOpts = DynOpts>(
  r: R,
  k: KeySpec
): TOpts | undefined =>
  keyOf(k)
    ? (pluginsOf(r)?.pluginOptions.get(keyOf(k)) as TOpts | undefined)
    : undefined;
/** Returns the schema element type registered for `keyOrPlugin`, falling back to its key. */
export const pluginElementType = (
  r: R,
  kp: string | { readonly key: string; readonly type?: string }
): string => {
  const k = keyOf(kp);
  if (!k) return '';
  const { schema } = readStateOf(r);
  const direct =
    schema.element(kp as any)?.type ??
    schema.element(k)?.type ??
    (!U.isString(kp) ? kp.type : undefined) ??
    pluginOptions<{ readonly type?: string }>(r, k)?.type;
  if (U.isString(direct)) return direct;
  let matched = '';
  for (const c of pluginsOf(r)?.getFacet(schemaFacet) ?? []) {
    if (!('pluginKey' in c) || c.pluginKey !== k) continue;
    const t =
      c.kind === 'node'
        ? c.node.type
        : c.kind === 'raw' && U.isObj(c.schema) && U.isObj(c.schema.element)
          ? c.schema.element.type
          : undefined;
    if (U.isString(t)) matched = t;
  }
  return matched || k;
};
/** Returns the resolved named shortcut specs declared by `keyOrPlugin` on `reader`. */
export const pluginShortcuts = (
  r: R,
  kp: KeySpec
): Readonly<Record<string, Shortcut>> => {
  const k = keyOf(kp);
  if (!k) return {};
  const list = (pluginsOf(r)?.facetValues.get(keymapFacet) ??
    []) as readonly KeymapEntry[];
  const out: Record<string, Shortcut> = {};
  for (const e of list) {
    if (e.pluginKey !== k || !isPlainRecord(e.shortcuts)) continue;
    for (const [name, raw] of entries(e.shortcuts)) {
      if (raw === undefined) continue;
      if (raw === null) delete out[name];
      else if (U.isFunction(raw)) out[name] = { handler: raw, keys: name };
      else {
        const { keys: ks, ...rest } = raw;
        if (ks === null) delete out[name];
        else {
          const nxt: Shortcut = {
            ...rest,
            ...(ks !== undefined ? { keys: ks } : {}),
          };
          out[name] = out[name] ? { ...out[name], ...nxt } : nxt;
        }
      }
    }
  }
  return out;
};
/** Flushes pending React input settlement on `editor`, if mounted. */
export const settleInput = (e: Ed): void => {
  e.getPort(ReactInputPort)?.settleInput?.();
};
/** Subscribes to typed-text notifications from the React input layer on `editor`. */
export const subscribeTypedText = (
  e: Ed,
  fn: (p: { readonly range?: unknown; readonly text: string }) => void
): (() => void) => e.getPort(ReactInputPort)?.subscribeTypedText?.(fn) ?? NOOP;
