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
import {
  historyBlocked,
  historyRegister,
  runHistoryMeta,
} from '../history-effects';
import { setPlugins } from '../plugin';
import { getOrInit, isFunction, isObj, isString } from '../plugin-utils';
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
import {
  collectContributions,
  evaluateTransferPlan,
  getSurfaceNodeLookup,
  resolveTransferNodes,
} from '../transfer-plan';
import { getTxDraft, TX_DRAFT } from '../tx-internal';
import type { Transaction } from '../tx-types';
import {
  type Commit,
  type CommitMeta,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type HistoryReadSnapshot,
  type HistoryResult,
  isElementNode,
  type NodeKey,
  type Path,
  type Selection,
} from '../types';
import { nodesEntries } from './nodes';
import { valueGet } from './roots';
import { selectionGet } from './selection-basic';

export { historyRegister, runHistoryMeta };

const NOOP = () => {};

const historySourceOf = (editor: Editor, rt = getSurfaceRuntime(editor)) =>
  getEditorHistoryCoordinator(editor) ?? rt?.getHistoryPort();

/** Runs a dry-run transaction against `editor` and discards all writes. */
export function canUpdate<T>(
  editor: Reader,
  fn: (tx: Transaction) => T
): [T] extends [void] ? Commit | boolean | null : T {
  const rt = getSurfaceRuntime(editor);
  const target = EDITOR_INTERNALS.has(editor as Editor)
    ? (editor as Editor)
    : rt?.getEditor();
  const controls = target ? EDITOR_INTERNALS.get(target) : undefined;
  if (!target || !controls || rt?.isDestroyed()) {
    throw new Error('Cannot read a destroyed editor');
  }
  return controls.runReadTransaction(target, fn) as [T] extends [void]
    ? Commit | boolean | null
    : T;
}

/** Dry-runs a command on `editor` and returns true when it succeeds without refusal. */
export function canCommand<In, Out>(
  editor: Editor,
  command: Command<In, Out>,
  ...input: [In] extends [void]
    ? []
    : undefined extends In
      ? [input?: In]
      : [input: In]
): boolean {
  const rt = getSurfaceRuntime(editor);
  if (!rt || rt.isWriteBlocked()) return false;
  let ok = false;
  const commit = canUpdate(editor, (tx) => {
    const res = (tx.run as (c: Command<In, Out>, i?: In) => Out)(
      command,
      input[0]
    );
    ok = res !== false;
  });
  return Boolean(ok && commit !== null);
}

/** Runs an update transaction on `editor` and returns an `EditorUpdateResult`. */
export function updateResult<T = void>(
  editor: Editor,
  metaOrFn: CommitMeta | ((tx: Transaction) => T),
  maybeFn?: (tx: Transaction) => T
): EditorUpdateResult<T> {
  const rt = getSurfaceRuntime(editor);
  if (!rt || rt.isWriteBlocked()) {
    return {
      reason: !rt || rt.isDestroyed() ? 'destroyed' : 'read-only',
      status: 'refused',
    };
  }
  let val!: T;
  const run = typeof metaOrFn === 'function' ? metaOrFn : maybeFn;
  if (!run) {
    return { reason: 'policy', status: 'refused' };
  }
  const session = rt.getSession();
  const nested = resultSessions.has(session);
  resultSessions.add(session);
  let commit: unknown = null;
  try {
    commit =
      typeof metaOrFn === 'function'
        ? editor.update((tx) => {
            val = run(tx);
          })
        : editor.update(metaOrFn, (tx) => {
            val = run(tx);
          });
  } finally {
    if (!nested) resultSessions.delete(session);
  }
  if (commit != null) {
    return { status: 'committed', value: val };
  }
  const refusal = rt.getLastRefusal?.();
  return {
    ...(refusal !== undefined ? { refusal } : {}),
    status: refusal !== undefined ? 'refused' : 'unchanged',
    value: val,
  };
}

/** Returns the most recent committed transaction on `editor`, or `null`. */
export const lastCommitGet = (editor: Editor): Commit | null =>
  getSurfaceRuntime(editor)?.getLastCommit() ?? null;

/** Returns true when `editor` is backed by a projected view or lens. */
export const isEditorProjected = (editor: Editor): boolean =>
  Boolean(
    getSurfaceRuntime(editor)?.isProjected() ?? readStateOf(editor).isProjected
  );

/** Returns a persisted document envelope `{ document, schema, selection? }` for `editor`. */
export const persistedGet = (
  editor: Editor,
  options?: { readonly selection?: boolean }
): {
  readonly document: DocumentValue & {
    readonly children: ReadonlyArray<
      ElementNode & { readonly children: readonly any[] }
    >;
  };
  readonly schema: SchemaIdentity;
  readonly selection?: Selection | null;
} => ({
  document: valueGet(editor),
  schema: editor.state.schema.identity(),
  ...(options?.selection ? { selection: selectionGet(editor) } : {}),
});

/** Returns the underlying main-root `ChunkedList` when available on `editor`. */
export const chunksGet = (
  editor: Editor,
  root?: string
): ChunkedList<Descendant> | null =>
  readStateOf(editor).getChunks?.(root === 'main' ? undefined : root) ?? null;

type IndexCacheEntry = readonly [number, number, unknown, unknown];
type IndexArgCache = readonly [
  WeakMap<object, IndexCacheEntry>,
  Map<unknown, IndexCacheEntry>,
];
const INDEX_CACHES =
  /*#__PURE__*/
  new WeakMap<
    EditorSurfaceRuntime,
    WeakMap<object, Map<object, IndexArgCache>>
  >();

/** Reads a memoized derived index value from `editor`. */
export function indexGet<T>(
  editor: Editor,
  index: {
    readonly compute?: (ctx: Editor, arg?: any) => T;
    readonly equals?: (a: T, b: T) => boolean;
  },
  arg?: unknown
): T {
  if (!isFunction(index?.compute)) return undefined as T;
  const rt = getSurfaceRuntime(editor);
  if (!rt) return index.compute(editor, arg);
  const s = rt.getSession();
  const a = getOrInit(
    getOrInit(
      getOrInit(INDEX_CACHES, rt, () => new WeakMap()),
      s,
      () => new Map()
    ),
    index,
    (): IndexArgCache => [new WeakMap(), new Map()]
  );
  const cache = isObj(arg) || isFunction(arg) ? a[0] : a[1];
  const prev = cache.get(arg);
  const pv = rt.isProjected() ? rt.getProjectedRead() : undefined;
  if (
    prev &&
    prev[0] === s.version &&
    prev[1] === s.readEpoch &&
    (!pv || prev[2] === pv)
  ) {
    return prev[3] as T;
  }
  const next = index.compute(editor, arg);
  const val =
    prev && isFunction(index.equals) && index.equals(prev[3] as T, next)
      ? (prev[3] as T)
      : next;
  cache.set(arg, [s.version, s.readEpoch, pv, val]);
  return val;
}

/** Finds the unique node holding `property === value` on an editor or transaction. */
export function uniqueHolder(
  reader: Reader,
  property: string,
  value: unknown,
  opts?: { readonly root?: string }
): Readonly<{ key: NodeKey; path: Path; root: string }> | null {
  if (value === undefined) return null;
  const rootsFor = (allRoots: Readonly<Record<string, unknown>>) =>
    opts?.root !== undefined
      ? [normRoot(opts.root)]
      : [undefined, ...Object.keys(allRoots)];
  const hit = (key: NodeKey, path: Path, root: string) =>
    Object.freeze({ key, path, root });
  if (TX_DRAFT in reader) {
    const tx = reader as unknown as Transaction;
    const draft = getTxDraft(tx);
    for (const r of rootsFor(draft.curValue.roots ?? {})) {
      const root = r ?? 'main';
      for (const [node, path] of nodesEntries(tx, { root })) {
        if (
          isElementNode(node) &&
          Object.hasOwn(node, property) &&
          sameValue((node as Record<string, unknown>)[property], value)
        ) {
          return hit(
            draft.params.getNodeKey?.(node) ??
              (isString(node.id) ? node.id : ''),
            path,
            root
          );
        }
      }
    }
    return null;
  }
  countWork('unique.holderQuery');
  const ed = reader as Editor;
  const rt = getSurfaceRuntime(ed);
  const lookup = getSurfaceNodeLookup(ed);
  if (!rt || !lookup || rt.isDestroyed()) return null;
  const session = rt.getSession();
  for (const r of rootsFor(rt.getProjectedRead().roots)) {
    const root = r ?? 'main';
    const propMap = lookup.ensurePropMap(
      lookup.getRootNodeLookupIndex(root, session),
      property
    );
    let match = propMap.get(value);
    if (!match && isObj(value)) {
      for (const [cand, entry] of propMap) {
        if (sameValue(cand, value)) {
          match = entry;
          break;
        }
      }
    }
    if (match) return hit(session.getNodeKey(match[0]), match[1], root);
  }
  return null;
}

/** Evaluates whether a node or text transfer plan is admitted by `editor`. */
export const transferCheck = (
  editor: Editor,
  input?: unknown,
  options?: { readonly intent?: 'copy' | 'move' }
): {
  readonly admitted: boolean;
  readonly reason?: string;
  readonly to?: unknown;
} => {
  const rt = getSurfaceRuntime(editor);
  if (!rt || rt.isWriteBlocked()) {
    return { admitted: false, reason: 'read-only-target' };
  }
  if (input == null) return { admitted: true };
  for (const accept of collectContributions<any>(editor, 'transfer.accept')) {
    if (isFunction(accept?.check)) {
      const res = accept.check(editor, input, options);
      if (res !== undefined) return res;
    }
  }
  const p = evaluateTransferPlan(rt, editor, input, options?.intent);
  return p.admitted
    ? { admitted: true, to: p.text ? { point: p.text.point } : p.targetEdge }
    : { admitted: false, reason: p.reason };
};

/** Resolves the draggable/transferable node keys for `options` (or selection) in `editor`. */
export const transferNodes = (
  editor: Editor,
  options?: Record<string, unknown>
): readonly NodeKey[] => {
  let keys = resolveTransferNodes(editor, options);
  for (const accept of collectContributions<any>(editor, 'transfer.accept')) {
    if (isFunction(accept?.nodes)) {
      const next = accept.nodes(editor, options, keys);
      if (Array.isArray(next)) keys = next;
    }
  }
  return keys;
};

/** Returns true when a history controller is active on `editor`. */
export const hasHistory = (editor: Editor): boolean =>
  Boolean(historySourceOf(editor));

const canReplayHistory = (
  editor: Editor,
  key: 'canRedo' | 'canUndo'
): boolean => {
  const rt = writableSurface(editor);
  return Boolean(rt && historySourceOf(editor, rt)?.[key]?.());
};

const replayHistory = (
  editor: Editor,
  dir: 'redo' | 'undo',
  options?: Readonly<Record<string, unknown>>
): HistoryResult => {
  const rt = writableSurface(editor);
  if (!rt) return historyBlocked(getSurfaceRuntime(editor));
  const c = options === undefined && getEditorHistoryCoordinator(editor);
  if (c) return c[dir]() as HistoryResult;
  const p = rt.getHistoryPort();
  return (
    p?.[`${dir}Result`]?.(options) ?? {
      status: p?.[dir](options) ? 'applied' : 'empty',
    }
  );
};

/** Returns true when `editor` has an undo entry available. */
export const canUndo = (editor: Editor): boolean =>
  canReplayHistory(editor, 'canUndo');

/** Returns true when `editor` has a redo entry available. */
export const canRedo = (editor: Editor): boolean =>
  canReplayHistory(editor, 'canRedo');

/** Returns the pending async history replay direction (`'undo' | 'redo' | null`). */
export const historyPending = (editor: Editor): 'redo' | 'undo' | null =>
  historySourceOf(editor)?.pending?.() ?? null;

/** Returns the history snapshot for `editor`. */
export const historySnapshot = (editor: Editor): HistoryReadSnapshot =>
  getSurfaceRuntime(editor)?.getHistoryPort()?.getSnapshot?.() ?? {
    pending: () => historyPending(editor),
    redos: [],
    undos: [],
  };

/** Runs undo on `editor`. */
export const undo = (
  editor: Editor,
  options?: Readonly<Record<string, unknown>>
): HistoryResult => replayHistory(editor, 'undo', options);

/** Runs redo on `editor`. */
export const redo = (
  editor: Editor,
  options?: Readonly<Record<string, unknown>>
): HistoryResult => replayHistory(editor, 'redo', options);

/** Reconfigures an installed plugin compartment or replaces plugins on `editor`. */
export const reconfigurePlugins = (
  editor: Editor,
  slotOrPlugins: unknown,
  next?: unknown
): void => {
  const rt = getSurfaceRuntime(editor);
  if (!rt || rt.isWriteBlocked()) return;
  if (Array.isArray(slotOrPlugins) && next === undefined) {
    setPlugins(editor, slotOrPlugins as readonly Plugin[]);
    return;
  }
  const slotKey = isString(slotOrPlugins)
    ? slotOrPlugins
    : isObj(slotOrPlugins) && isString(slotOrPlugins.key)
      ? slotOrPlugins.key
      : undefined;
  if (!slotKey || next === undefined) return;
  const targetKey = slotKey.startsWith('compartment:')
    ? slotKey
    : `compartment:${slotKey}`;
  const current = editor.state.plugins.rawPlugins;
  const replacement =
    isObj(slotOrPlugins) && isFunction(slotOrPlugins.of)
      ? (slotOrPlugins.of as (v: unknown) => Plugin)(next)
      : (next as Plugin);
  let replaced = false;
  const updated = current.map((p: Plugin) => {
    const k = isObj(p) && isString(p.key) ? p.key : undefined;
    if (k === targetKey || k === slotKey) {
      replaced = true;
      return replacement;
    }
    return p;
  });
  setPlugins(editor, replaced ? updated : [...updated, replacement]);
};

const pluginsOfReader = (reader: Reader) => {
  if (TX_DRAFT in reader) {
    return getTxDraft(reader as unknown as Transaction)?.params.plugins;
  }
  return readStateOf(reader).plugins;
};

/** Returns true when a plugin key or handle is installed on `reader`'s editor. */
export const hasPlugin = (
  reader: Reader,
  keyOrPlugin: string | { readonly key: string }
): boolean => {
  const key = isString(keyOrPlugin) ? keyOrPlugin : keyOrPlugin?.key;
  if (!key) return false;
  return Boolean(pluginsOfReader(reader)?.pluginKeys.has(key));
};

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- dynamic plugin options bag default
type DynamicPluginOptions = Readonly<Record<string, any>>;

/** Returns the merged options for an installed plugin on `reader`, if any. */
export const pluginOptions = <TOpts = DynamicPluginOptions>(
  reader: Reader,
  keyOrPlugin: string | { readonly key: string }
): TOpts | undefined => {
  const key = isString(keyOrPlugin) ? keyOrPlugin : keyOrPlugin?.key;
  if (!key) return undefined;
  return pluginsOfReader(reader)?.pluginOptions.get(key) as TOpts | undefined;
};

/** Returns the schema element type registered for `keyOrPlugin`, falling back to its key. */
export const pluginElementType = (
  reader: Reader,
  keyOrPlugin: string | { readonly key: string; readonly type?: string }
): string => {
  const key = isString(keyOrPlugin)
    ? keyOrPlugin
    : isObj(keyOrPlugin) && isString(keyOrPlugin.key)
      ? keyOrPlugin.key
      : '';
  if (!key) return '';
  const { schema } = readStateOf(reader);
  const schemaType =
    schema.element(keyOrPlugin as any)?.type ?? schema.element(key)?.type;
  if (isString(schemaType)) return schemaType;
  if (!isString(keyOrPlugin) && isString(keyOrPlugin.type)) {
    return keyOrPlugin.type;
  }
  const opts = pluginOptions<{ readonly type?: string }>(reader, key);
  if (isString(opts?.type)) return opts.type;
  const plugins = pluginsOfReader(reader);
  if (plugins) {
    let matched: string | undefined;
    for (const contrib of plugins.getFacet(schemaFacet)) {
      if (contrib.kind === 'node' && contrib.pluginKey === key) {
        matched = contrib.node.type;
      } else if (
        contrib.kind === 'raw' &&
        contrib.pluginKey === key &&
        isObj(contrib.schema) &&
        isObj(contrib.schema.element) &&
        isString(contrib.schema.element.type)
      ) {
        matched = contrib.schema.element.type;
      }
    }
    if (matched) return matched;
  }
  return key;
};

/** Resolved shortcut specification returned by `pluginShortcuts` (with cleared bindings omitted). */
type ResolvedPluginShortcutSpec = Omit<PluginShortcutSpec, 'keys'> & {
  readonly keys?: string | readonly string[];
};

/** Returns the resolved named shortcut specs declared by `keyOrPlugin` on `reader`. */
export const pluginShortcuts = (
  reader: Reader,
  keyOrPlugin: string | { readonly key: string }
): Readonly<Record<string, ResolvedPluginShortcutSpec>> => {
  const key = isString(keyOrPlugin) ? keyOrPlugin : keyOrPlugin?.key;
  if (!key) return {};
  const entries = (pluginsOfReader(reader)?.facetValues.get(keymapFacet) ??
    []) as readonly KeymapEntry[];
  const merged: Record<string, ResolvedPluginShortcutSpec> = {};
  for (const entry of entries) {
    if (entry.pluginKey !== key || !isPlainRecord(entry.shortcuts)) continue;
    for (const [name, raw] of Object.entries(entry.shortcuts)) {
      if (raw === undefined) continue;
      if (raw === null) {
        delete merged[name];
      } else if (isFunction(raw)) {
        merged[name] = { handler: raw, keys: name };
      } else {
        const prev = merged[name];
        const { keys, ...rest } = raw;
        if (keys === null) delete merged[name];
        else {
          const nextSpec: ResolvedPluginShortcutSpec = {
            ...rest,
            ...(keys !== undefined ? { keys } : {}),
          };
          merged[name] = prev ? { ...prev, ...nextSpec } : nextSpec;
        }
      }
    }
  }
  return merged;
};

/** Flushes pending React input settlement on `editor`, if mounted. */
export const settleInput = (editor: Editor): void => {
  editor.getPort(ReactInputPort)?.settleInput?.();
};

/** Subscribes to typed-text notifications from the React input layer on `editor`. */
export const subscribeTypedText = (
  editor: Editor,
  listener: (payload: {
    readonly range?: unknown;
    readonly text: string;
  }) => void
): (() => void) =>
  editor.getPort(ReactInputPort)?.subscribeTypedText?.(listener) ?? NOOP;
