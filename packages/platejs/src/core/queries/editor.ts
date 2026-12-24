import type { ChunkedList } from '../chunk-list';
import { pathCompare, sameValue } from '../clone';
import {
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
} from '../commit-pipeline';
import {
  getEditorHistoryCoordinator,
  reconfigureEditorPlugins,
} from '../editor';
import { CMD_STATE_TX } from '../editor-plugins';
import { evaluateTransferPlan, getSurfaceNodeLookup } from '../editor-read';
import type { Editor, EditorRead } from '../editor-types';
import { readMiddleware } from '../kernel-read';
import { getOrInit, isFunction, isObj, isString } from '../plugin-utils';
import { countWork, DOMHostPort, ReactInputPort } from '../ports';
import { type Reader, readStateOf } from '../reader';
import type { SchemaIdentity } from '../schema';
import { explicitRootOf } from '../selection-root';
import { normalizeMappedRoot as normRoot } from '../step-mapping';
import { dedupeNodeSelectionPaths } from '../tx';
import { getTxDraft, TX_DRAFT } from '../tx-internal';
import type { Transaction } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Commit,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type HistoryEffectRegistration,
  type HistoryReadSnapshot,
  type HistoryRecordResult,
  type HistoryResult,
  isElementNode,
  type NodeKey,
  type Path,
  type Selection,
} from '../types';
import { nodeGet, nodeKey, nodesBlocks, nodesEntries } from './nodes';
import { valueGet } from './roots';
import { selectionGet, selectionNodeEntries } from './selection';

const NOOP = () => {};

const historySourceOf = (editor: Editor, rt = getSurfaceRuntime(editor)) =>
  getEditorHistoryCoordinator(editor) ?? rt?.getHistoryPort();

const historyBlocked = (
  rt: EditorSurfaceRuntime | undefined
): HistoryResult => ({
  reason: rt?.isDestroyed() ? 'destroyed' : 'read-only',
  status: 'blocked',
});

/** Runs a dry-run transaction against `editor` and discards all writes. */
export function canUpdate<T>(
  editor: Reader,
  fn: (tx: Transaction) => T
): [T] extends [void] ? Commit | boolean | null : T {
  const cmdTx = (
    editor as Reader & {
      readonly [CMD_STATE_TX]?: (fn: (tx: Transaction) => unknown) => unknown;
    }
  )[CMD_STATE_TX];
  if (cmdTx) {
    return cmdTx(fn) as [T] extends [void] ? Commit | boolean | null : T;
  }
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

/** Returns the most recent committed transaction on `editor`, or `null`. */
export const lastCommitGet = (editor: Editor): Commit | null =>
  getSurfaceRuntime(editor)?.getLastCommit() ?? null;

/** Returns true when `editor`'s active view holds focus. */
export const isEditorFocused = (editor: Editor): boolean =>
  getSurfaceRuntime(editor)?.isFocused() ??
  Boolean(editor.getPort(DOMHostPort)?.isFocused());

/** Returns true when `editor`'s active view is in viewing mode. */
export const isEditorViewing = (editor: Editor): boolean =>
  getSurfaceRuntime(editor)?.isViewing() ?? false;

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
    readonly compute?: (ctx: EditorRead, arg?: any) => T;
    readonly equals?: (a: T, b: T) => boolean;
  },
  arg?: unknown
): T {
  if (!isFunction(index?.compute)) return undefined as T;
  const rt = getSurfaceRuntime(editor);
  if (!rt) return index.compute(editor.read, arg);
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
  const next = index.compute(editor.read, arg);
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
  const ed = reader as Editor | EditorRead;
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
  return readMiddleware(rt)('transfer.check', input, (resolved) => {
    if (resolved == null) return { admitted: true };
    const p = evaluateTransferPlan(rt, editor.read, resolved, options?.intent);
    return p.admitted
      ? { admitted: true, to: p.text ? { point: p.text.point } : p.targetEdge }
      : { admitted: false, reason: p.reason };
  });
};

/** Resolves the draggable/transferable node keys for `options` (or selection) in `editor`. */
export const transferNodes = (
  editor: Editor,
  options?: Record<string, unknown>
): readonly NodeKey[] => {
  const rt = getSurfaceRuntime(editor);
  if (!rt) return [];
  const lookup = getSurfaceNodeLookup(editor)?.findByKeyOrRefWithRoot;
  return readMiddleware(rt)(
    'transfer.nodes',
    options,
    (): readonly NodeKey[] => {
      if (rt.isDestroyed()) return [];
      const sel = selectionGet(editor);
      const selRoot = explicitRootOf(sel);
      const nodeArg = options?.node;
      let targetRoot =
        explicitRootOf(options) ??
        (nodeArg === undefined ? (selRoot ?? rt.scopedRoot) : rt.scopedRoot);
      let resolvedPath: Path | null = null;
      if (nodeArg !== undefined) {
        if (Array.isArray(nodeArg)) resolvedPath = nodeArg as Path;
        else if (lookup) {
          const hit = lookup(nodeArg, targetRoot);
          if (hit) {
            resolvedPath = hit.entry[1];
            targetRoot ??= hit.root;
          }
        }
        if (!resolvedPath) return [];
      }
      const selPaths =
        sel?.kind === 'node' && (selRoot ?? 'main') === (targetRoot ?? 'main')
          ? selectionNodeEntries(editor, optRoot(targetRoot)).map(([, p]) => p)
          : [];
      const rawPaths = resolvedPath
        ? selPaths.some((p) => pathCompare(p, resolvedPath) === 0)
          ? selPaths
          : [resolvedPath]
        : selPaths.length
          ? selPaths
          : sel?.kind === 'text'
            ? nodesBlocks(editor, {
                at: sel,
                mode: 'lowest',
                ...optRoot(targetRoot),
              }).map(([, p]) => p)
            : sel?.kind === 'grid'
              ? [sel.tablePath]
              : [];
      return dedupeNodeSelectionPaths(rawPaths).flatMap((p) => {
        const node = nodeGet(editor, p, targetRoot);
        const key = isElementNode(node)
          ? nodeKey(editor, node, targetRoot)
          : null;
        return key !== null ? [key] : [];
      });
    }
  );
};

const writableSurface = (editor: Editor): EditorSurfaceRuntime | undefined => {
  const rt = getSurfaceRuntime(editor);
  return rt && !rt.isWriteBlocked() ? rt : undefined;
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

export const HISTORY_QUERY_FNS = {
  canRedo,
  canUndo,
  hasRedo: canRedo,
  hasUndo: canUndo,
  pending: historyPending,
};

const writableHistoryPort = (editor: Editor) =>
  writableSurface(editor)?.getHistoryPort() as Record<string, any> | undefined;

export const runHistoryMeta = (
  editor: Editor,
  meta: { merge?: boolean; save?: boolean },
  fn?: () => void
): void => {
  const rt = writableSurface(editor);
  if (!rt) return;
  const ov =
    fn && (meta.merge === false ? rt.withoutMerging : rt.withoutSaving);
  if (ov) {
    ov(fn);
    return;
  }
  rt.historyMetaStack?.push(meta);
  if (fn) {
    try {
      fn();
    } finally {
      rt.historyMetaStack?.pop();
    }
  }
};

/** Clears history stacks on `editor`. */
export const historyClear = (editor: Editor): void => {
  writableHistoryPort(editor)?.clear();
};

/** Records an effect entry into `editor`'s history stack. */
export const historyRecord = (
  editor: Editor,
  effect: unknown,
  payload?: unknown,
  options?: Readonly<Record<string, unknown>>
): HistoryRecordResult =>
  writableHistoryPort(editor)?.record?.(effect, payload, options) ?? {
    status: 'skipped',
  };

/** Registers a history effect handler on `editor`. */
export const historyRegister = <T = any>(
  editor: Editor,
  effect: unknown,
  options: HistoryEffectRegistration<T>
): (() => void) =>
  writableHistoryPort(editor)?.register?.(effect, options) ?? NOOP;

/** Reverts a recorded history entry or target on `editor`. */
export const historyRevert = (
  editor: Editor,
  target: unknown,
  options?: Readonly<Record<string, unknown>>
): HistoryResult => {
  const port = writableHistoryPort(editor);
  return port
    ? (port.revert?.(target, options) ?? { status: 'empty' })
    : historyBlocked(getSurfaceRuntime(editor));
};

/** Runs `fn` without merging commits into the previous history batch. */
export const historyWithoutMerging = (editor: Editor, fn: () => void): void =>
  runHistoryMeta(editor, { merge: false }, fn);

/** Runs `fn` without recording commits into the history stack. */
export const historyWithoutSaving = (editor: Editor, fn: () => void): void =>
  runHistoryMeta(editor, { save: false }, fn);

/** Marks the next commit on `editor` to start a new history batch. */
export const historyNewBatch = (editor: Editor): void =>
  runHistoryMeta(editor, { merge: false });

/** Marks the next commit on `editor` to skip history recording. */
export const historySkip = (editor: Editor): void =>
  runHistoryMeta(editor, { save: false });

/** Reconfigures an installed plugin compartment or slot on `editor`. */
export const reconfigurePlugins = (
  editor: Editor,
  slotOrPlugin: unknown,
  next?: unknown
): void => {
  const rt = getSurfaceRuntime(editor);
  if (!rt?.isWriteBlocked() && next !== undefined) {
    reconfigureEditorPlugins(editor, slotOrPlugin, next);
  }
};

/** Returns true when a plugin key or handle is installed on `reader`'s editor kit. */
export const hasPlugin = (
  reader: Reader,
  keyOrPlugin: string | { readonly key: string }
): boolean => {
  const key = isString(keyOrPlugin) ? keyOrPlugin : keyOrPlugin?.key;
  if (!key) return false;
  const ed =
    TX_DRAFT in reader
      ? (getTxDraft(reader as unknown as Transaction)?.params.editor as
          | Editor
          | undefined)
      : (reader as Editor);
  return Boolean(ed?.kit?.pluginsByKey?.has(key));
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
