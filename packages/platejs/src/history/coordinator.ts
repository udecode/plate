import type { Editor } from '../core/editor';
import { bindHistoryCoordinator } from '../core/history-coordinator-binding';
import { HistoryReplayPort, type HistoryReplayPortApi } from '../core/ports';
import type { Commit, HistoryEntryView, Selection, Step } from '../core/types';
import { type LinearEntry, linearRecorders } from './runtime';
import type { HistoryJSON, HistorySnapshot } from './snapshot-types';

type SnapshotCapableHistoryPort = HistoryReplayPortApi & {
  readonly restore?: (snapshot: HistorySnapshot) => boolean;
  readonly toJSON?: () => HistoryJSON;
};

const EMPTY_HISTORY_JSON: HistoryJSON = {
  redos: [],
  schema: {},
  undos: [],
  version: 9,
};

const getHistoryPort = (editor: Editor) =>
  editor.getPort(HistoryReplayPort) as SnapshotCapableHistoryPort | undefined;

const readEditorHistoryJSON = (editor: Editor): HistoryJSON => {
  const port = getHistoryPort(editor);
  if (port?.toJSON) return port.toJSON() as HistoryJSON;
  const lin = port ? linearRecorders.get(port) : undefined;
  if (!lin) return EMPTY_HISTORY_JSON;
  const inv = lin.host.steps.invertSteps;
  const ser = (st: readonly LinearEntry[], flip: boolean) =>
    st.map((e) => ({
      ...e.view,
      effects: e.effects.map(({ label }) => ({ label })),
      selectionAfter: e.selectionAfter,
      selectionBefore: e.selectionBefore,
      steps: flip ? inv(e.steps) : e.steps,
    }));
  return {
    redos: ser(lin.instance.state.redoStack, false),
    schema: {},
    undos: ser(lin.instance.state.undoStack, true),
    version: 9,
  };
};

const restoreEditorHistorySnapshot = (
  editor: Editor,
  snapshot: HistorySnapshot,
  preserveActiveBatch = false
): boolean => {
  const port = getHistoryPort(editor);
  if (port?.restore) return port.restore(snapshot);
  const lin = port ? linearRecorders.get(port) : undefined;
  if (!lin) return false;
  const inv = lin.host.steps.invertSteps;
  const { redoStack, undoStack } = lin.instance.state;
  const limit = Math.max(0, Math.floor(lin.options.maxDepth ?? 100));
  lin.effects.length = 0;
  undoStack.length = 0;
  redoStack.length = 0;
  for (const [st, flip, raw] of [
    [undoStack, true, snapshot.undos],
    [redoStack, false, snapshot.redos],
  ] as const) {
    if (limit <= 0) continue;
    for (const item of raw.slice(-limit)) {
      const r = (item ?? {}) as Record<string, unknown>;
      const s = Array.isArray(r.steps) ? (r.steps as Step[]).slice() : [];
      st.push({
        effects: [],
        selectionAfter: (r.selectionAfter as Selection | null) ?? null,
        selectionBefore: (r.selectionBefore as Selection | null) ?? null,
        steps: flip ? inv(s) : s,
        view: {
          effects: [],
          id: lin.nextId?.() ?? 0,
          ...(typeof r.origin === 'string' && { origin: r.origin }),
          timestamp: typeof r.timestamp === 'number' ? r.timestamp : 0,
          ...(typeof r.userId === 'string' && { userId: r.userId }),
        } as HistoryEntryView,
      });
    }
  }
  if (!preserveActiveBatch) lin.markSeparate?.();
  for (const fn of lin.listeners) fn();
  return true;
};

/** Return value reported by a custom history coordinator action callback. */
export type HistoryCoordinatorActionResult =
  | 'applied'
  | 'blocked'
  | 'skipped'
  | boolean
  | void;

/** External undoable action registered directly on a history coordinator. */
export type HistoryCoordinatorAction = Readonly<{
  id?: string;
  label?: string;
  mergeKey?: string;
  mergeWindowMs?: number;
  redo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
  scopeKey?: string;
  undo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
}>;

/** Timeline record for a single undoable editor or action entry. */
export type HistoryCoordinatorEntry = Readonly<{
  id: string;
  key?: string;
  kind: 'action' | 'editor';
  label?: string;
  timestamp: number;
}>;

/** Notification emitted when a coordinator replays an undo or redo step. */
export type HistoryCoordinatorStepEvent = Readonly<{
  direction: 'redo' | 'undo';
  entry: HistoryCoordinatorEntry;
  status: 'applied' | 'blocked' | 'failed' | 'revealed' | 'skipped';
}>;

/** Context passed to `ensureMounted` before replaying an unmounted scope. */
export type HistoryCoordinatorEnsureMountedInfo = Readonly<{
  direction: 'redo' | 'undo';
  entry: HistoryCoordinatorEntry;
  root?: string;
}>;

/** Result returned by `ensureMounted` indicating whether a scope became mounted. */
export type HistoryCoordinatorEnsureMountedResult =
  | boolean
  | 'revealed'
  | Readonly<{ mounted: boolean; scopeId: string }>;

/** Options customizing how an editor scope attaches to a history coordinator. */
export type HistoryCoordinatorAttachOptions = Readonly<{
  label?: string;
  preserve?: boolean;
}>;

/** Filter options scoping coordinator undo or redo replay to an editor or root. */
export type HistoryCoordinatorReplayOptions = Readonly<{
  editorId?: string;
  root?: string;
  [key: string]: unknown;
}>;

/** Configuration options for creating a multi-editor history coordinator. */
export type HistoryCoordinatorOptions = Readonly<{
  ensureMounted?: (
    key: string,
    info: HistoryCoordinatorEnsureMountedInfo
  ) =>
    | HistoryCoordinatorEnsureMountedResult
    | Promise<HistoryCoordinatorEnsureMountedResult>;
  id?: string;
  maxDepth?: number;
  maxRetainedBytes?: number;
  maxRetainedEditors?: number;
  onStep?: (event: HistoryCoordinatorStepEvent) => void;
}>;

/** Outcome object returned by coordinator undo and redo operations. */
export type HistoryCoordinatorResult = Readonly<{
  entry?: HistoryCoordinatorEntry;
  handled?: boolean;
  scopeId?: string;
  status:
    | 'applied'
    | 'blocked'
    | 'busy'
    | 'empty'
    | 'failed'
    | 'revealed'
    | 'skipped';
}>;

/** Coordinator unifying undo and redo stacks across multiple editors and actions. */
export interface HistoryCoordinator {
  readonly attach: (
    key: string,
    editorOrHistory: Editor | HistoryReplayPortApi | Record<string, unknown>,
    options?: HistoryCoordinatorAttachOptions
  ) => () => void;
  readonly canRedo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  readonly canUndo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  readonly clear: (key?: string) => void;
  readonly destroy: () => void;
  readonly ensureMounted?: (
    scopeId: string
  ) => Promise<Readonly<{ mounted: boolean; scopeId: string }>>;
  readonly entries: (
    branch?: 'redo' | 'undo'
  ) => readonly HistoryCoordinatorEntry[];
  readonly getActiveKey: () => string | null;
  readonly getRetainedKeys: () => readonly string[];
  readonly id?: string;
  readonly matchesEditorId: (editorId: string) => boolean;
  readonly record: (action: HistoryCoordinatorAction) => string;
  readonly redo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
  readonly remove: (id: string) => boolean;
  readonly setActive: (key: string | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
  readonly undoAction: (id: string) => Promise<HistoryCoordinatorResult>;
}

interface AttachedScope {
  readonly editor?: Editor;
  readonly editorId?: string;
  readonly history: HistoryReplayPortApi;
  readonly key: string;
  readonly unsubscribe?: () => void;
}

interface InternalEntry {
  action?: HistoryCoordinatorAction;
  entry: HistoryCoordinatorEntry;
}

interface HistoryLike {
  readonly canRedo?: () => boolean;
  readonly canUndo?: () => boolean;
  readonly clear?: () => void;
  readonly redo?: () => boolean | { readonly status?: string };
  readonly undo?: () => boolean | { readonly status?: string };
}

function toHistoryPort(
  target: Editor | HistoryReplayPortApi | Record<string, unknown>
): HistoryReplayPortApi {
  const t = target as HistoryReplayPortApi & {
    readonly getPort?: (
      token: typeof HistoryReplayPort
    ) => HistoryLike | undefined;
    readonly history?: HistoryLike;
  };
  if (typeof t?.undo === 'function' && typeof t.redo === 'function') return t;
  const hist = t?.getPort?.(HistoryReplayPort) ?? t?.history;
  const run = (dir: 'redo' | 'undo') => () => {
    const r = hist?.[dir]?.();
    return typeof r === 'boolean'
      ? r
      : r?.status === 'applied' || r?.status === 'pending';
  };
  return {
    canRedo: () => Boolean(hist?.canRedo?.()),
    canUndo: () => Boolean(hist?.canUndo?.()),
    clear: () => hist?.clear?.(),
    redo: run('redo'),
    undo: run('undo'),
  };
}

const SKIP_COMMIT_ORIGINS = new Set<string>([
  'editor:init',
  'history:redo',
  'history:undo',
  'session:swap',
  'sync:hydrate',
  'sync:remote',
]);

function isRecordableEditorCommit({
  docChanged,
  meta,
  steps,
}: Commit): boolean {
  if (!docChanged) return false;
  if (
    typeof meta?.origin === 'string' &&
    SKIP_COMMIT_ORIGINS.has(meta.origin)
  ) {
    return false;
  }
  const m = meta as Record<string, unknown> | undefined;
  return (
    meta?.save !== false &&
    m?.skipHistory !== true &&
    m?.history !== 'skip' &&
    m?.history !== false &&
    steps.some((s) => s.kind !== 'setSelection')
  );
}

/** Creates a history coordinator that synchronizes undo/redo across multiple scopes. */
export function createHistoryCoordinator(
  options: HistoryCoordinatorOptions = {}
): HistoryCoordinator {
  const scopes = new Map<string, AttachedScope>();
  const retainedSnapshots = new Map<string, HistoryJSON>();
  const undoStack: InternalEntry[] = [];
  const redoStack: InternalEntry[] = [];
  const listeners = new Set<() => void>();
  let activeKey: string | null = null;
  let replayingKey: string | null = null;
  let seq = 0;
  let busy = false;
  const maxDepth = Math.max(1, options.maxDepth ?? 200);

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };
  const activeScope = () =>
    (activeKey !== null ? scopes.get(activeKey) : undefined) ??
    scopes.values().next().value ??
    null;
  const canScope = (s: AttachedScope, d: 'redo' | 'undo') =>
    d === 'undo' ? s.history.canUndo() : s.history.canRedo();
  const replayScope = (s: AttachedScope, d: 'redo' | 'undo') => {
    replayingKey = s.key;
    try {
      return s.history[d]();
    } finally {
      replayingKey = null;
    }
  };
  const pushCapped = (stack: InternalEntry[], item: InternalEntry) => {
    stack.push(item);
    if (stack.length > maxDepth) stack.splice(0, stack.length - maxDepth);
  };
  const pruneStacks = (pred: (item: InternalEntry) => boolean) => {
    for (const stack of [undoStack, redoStack]) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (pred(stack[i])) stack.splice(i, 1);
      }
    }
  };
  const stepResult = (
    entry: HistoryCoordinatorEntry,
    status: HistoryCoordinatorStepEvent['status'],
    scopeId?: string,
    emitDir?: 'redo' | 'undo'
  ): HistoryCoordinatorResult => {
    if (emitDir) options.onStep?.({ direction: emitDir, entry, status });
    return {
      entry,
      handled: status === 'applied' || status === 'revealed',
      ...(scopeId !== undefined && { scopeId }),
      status,
    };
  };

  const canTopEntryRun = (
    stack: readonly InternalEntry[],
    dir: 'redo' | 'undo'
  ): boolean => {
    const top = stack.at(-1);
    if (!top) {
      const s = activeScope();
      return Boolean(s && canScope(s, dir));
    }
    if (top.entry.kind === 'action') return true;
    const { key } = top.entry;
    if (!key) return false;
    const mounted = scopes.get(key);
    if (mounted) {
      return (
        (activeKey === null ||
          key === activeKey ||
          Boolean(options.ensureMounted)) &&
        canScope(mounted, dir)
      );
    }
    const snap = retainedSnapshots.get(key);
    return Boolean(
      snap?.[dir === 'undo' ? 'undos' : 'redos'].length &&
      typeof options.ensureMounted === 'function'
    );
  };

  const syncEditorUndoEntries = (
    editor: Editor,
    key: string,
    label?: string
  ): boolean => {
    const undoCount =
      getHistoryPort(editor)?.getSnapshot?.().undos.length ??
      readEditorHistoryJSON(editor).undos.length;
    let existing = 0;
    for (const i of undoStack) {
      if (i.entry.kind === 'editor' && i.entry.key === key) existing += 1;
    }
    if (undoCount <= existing) return false;
    for (let i = 0; i < undoCount - existing; i += 1) {
      pushCapped(undoStack, {
        entry: {
          id: `editor-${(seq += 1)}`,
          key,
          kind: 'editor',
          ...(label !== undefined && { label }),
          timestamp: Date.now(),
        },
      });
    }
    return true;
  };

  const runAction = async (
    item: InternalEntry,
    dir: 'redo' | 'undo'
  ): Promise<HistoryCoordinatorResult> => {
    if (!item.action) return stepResult(item.entry, 'skipped');
    try {
      const raw = await item.action[dir]();
      const status =
        raw === 'blocked' || raw === false
          ? 'blocked'
          : raw === 'skipped'
            ? 'skipped'
            : 'applied';
      return stepResult(item.entry, status, item.entry.key, dir);
    } catch {
      return stepResult(item.entry, 'failed', item.entry.key, dir);
    }
  };

  const ensureScopeReady = async (
    key: string,
    entry: HistoryCoordinatorEntry,
    dir: 'redo' | 'undo',
    allowSkipped: boolean
  ): Promise<HistoryCoordinatorResult | null> => {
    if (typeof options.ensureMounted !== 'function') {
      return stepResult(entry, 'blocked', key);
    }
    const ensured = await options.ensureMounted(key, { direction: dir, entry });
    if (ensured === 'revealed') return stepResult(entry, 'revealed', key, dir);
    if (allowSkipped && (ensured as unknown) === 'skipped') {
      return stepResult(entry, 'skipped', key);
    }
    const mountedObj =
      typeof ensured === 'object' && ensured !== null ? ensured.mounted : null;
    const ok = allowSkipped
      ? ensured === true || mountedObj === true
      : ensured !== false &&
        (ensured as unknown) !== 'blocked' &&
        mountedObj !== false;
    return ok ? null : stepResult(entry, 'blocked', key, dir);
  };

  const runEditorStep = async (
    { entry }: InternalEntry,
    dir: 'redo' | 'undo'
  ): Promise<HistoryCoordinatorResult> => {
    const { key } = entry;
    if (!key) return stepResult(entry, 'skipped');
    let scope = scopes.get(key);
    if (!scope) {
      const early = await ensureScopeReady(key, entry, dir, true);
      if (early) return early;
      scope = scopes.get(key);
      if (!scope) return stepResult(entry, 'blocked', key);
    }
    if (activeKey !== null && key !== activeKey) {
      const early = await ensureScopeReady(key, entry, dir, false);
      if (early) return early;
    }
    try {
      return stepResult(
        entry,
        replayScope(scope, dir) ? 'applied' : 'skipped',
        key,
        dir
      );
    } catch {
      return stepResult(entry, 'failed', key, dir);
    }
  };

  const executeStack = async (
    dir: 'redo' | 'undo'
  ): Promise<HistoryCoordinatorResult> => {
    if (busy) return { handled: false, status: 'busy' };
    busy = true;
    const src = dir === 'undo' ? undoStack : redoStack;
    const dst = dir === 'undo' ? redoStack : undoStack;
    try {
      while (src.length) {
        const top = src.pop();
        if (!top) break;
        const result = await (top.entry.kind === 'action'
          ? runAction(top, dir)
          : runEditorStep(top, dir));
        if (result.status === 'applied') {
          pushCapped(dst, top);
          notify();
          return result;
        }
        if (result.status !== 'skipped') {
          src.push(top);
          notify();
          return result;
        }
      }
      const scope = activeScope();
      if (!scope) {
        notify();
        return { handled: false, status: 'empty' };
      }
      const ok = replayScope(scope, dir);
      notify();
      return {
        handled: ok,
        scopeId: scope.key,
        status: ok ? 'applied' : 'empty',
      };
    } finally {
      busy = false;
    }
  };

  const coordinator: HistoryCoordinator = {
    attach: (key, editorOrHistory, attachOptions) => {
      const history = toHistoryPort(editorOrHistory);
      const editor =
        typeof editorOrHistory === 'object' &&
        editorOrHistory !== null &&
        typeof (editorOrHistory as Editor).subscribeCommit === 'function'
          ? (editorOrHistory as Editor)
          : undefined;
      const rawId = (editorOrHistory as { id?: unknown })?.id;
      const retained = retainedSnapshots.get(key);
      if (retained && editor) {
        const cur = readEditorHistoryJSON(editor);
        restoreEditorHistorySnapshot(
          editor,
          {
            redos: cur.undos.length ? cur.redos : [...retained.redos],
            revision: 0,
            schema: retained.schema,
            undos: [...retained.undos, ...cur.undos],
          },
          cur.undos.length > 0
        );
      }
      retainedSnapshots.delete(key);
      if (editor) syncEditorUndoEntries(editor, key, attachOptions?.label);

      const unsubCommit = editor?.subscribeCommit((commit) => {
        if (
          replayingKey !== key &&
          isRecordableEditorCommit(commit) &&
          syncEditorUndoEntries(editor, key, attachOptions?.label)
        ) {
          redoStack.length = 0;
          notify();
        }
      });
      const unbind = editor
        ? bindHistoryCoordinator(editor, {
            canRedo: coordinator.canRedo,
            canUndo: coordinator.canUndo,
            redo: coordinator.redo,
            subscribe: coordinator.subscribe,
            undo: coordinator.undo,
          })
        : undefined;

      const scope: AttachedScope = {
        editor,
        editorId: typeof rawId === 'string' ? rawId : undefined,
        history,
        key,
        unsubscribe: () => {
          unsubCommit?.();
          unbind?.();
        },
      };
      scopes.set(key, scope);
      activeKey = key;
      notify();
      return () => {
        scope.unsubscribe?.();
        if (scopes.get(key) === scope) {
          scopes.delete(key);
          if (attachOptions?.preserve && editor) {
            const snap = readEditorHistoryJSON(editor);
            if (snap.undos.length || snap.redos.length) {
              retainedSnapshots.set(key, snap);
            }
          } else if (!attachOptions?.preserve) {
            pruneStacks(
              (i) => i.entry.kind === 'editor' && i.entry.key === key
            );
          }
        }
        if (activeKey === key) activeKey = scopes.keys().next().value ?? null;
        notify();
      };
    },
    canRedo: () => canTopEntryRun(redoStack, 'redo'),
    canUndo: () => canTopEntryRun(undoStack, 'undo'),
    clear: (key) => {
      if (key === undefined) {
        undoStack.length = 0;
        redoStack.length = 0;
        retainedSnapshots.clear();
      } else {
        pruneStacks((i) => i.entry.key === key);
        retainedSnapshots.delete(key);
      }
      notify();
    },
    destroy: () => {
      for (const s of scopes.values()) s.unsubscribe?.();
      scopes.clear();
      retainedSnapshots.clear();
      undoStack.length = 0;
      redoStack.length = 0;
      listeners.clear();
      activeKey = null;
    },
    ensureMounted: (scopeId) =>
      Promise.resolve({ mounted: scopes.has(scopeId), scopeId }),
    entries: (branch = 'undo') =>
      [...(branch === 'redo' ? redoStack : undoStack)]
        .reverse()
        .map((i) => i.entry),
    getActiveKey: () => activeKey,
    getRetainedKeys: () => [...retainedSnapshots.keys()],
    ...(options.id !== undefined && { id: options.id }),
    matchesEditorId: (editorId) =>
      options.id === editorId ||
      [...scopes.values()].some(
        (s) => s.editorId === editorId || s.key === editorId
      ),
    record: (action) => {
      const now = Date.now();
      const mergeKey = action.mergeKey || undefined;
      const top = mergeKey ? undoStack.at(-1) : undefined;
      const win = action.mergeWindowMs ?? top?.action?.mergeWindowMs ?? 500;
      let id: string;
      if (
        mergeKey &&
        top?.entry.kind === 'action' &&
        top.action?.mergeKey === mergeKey &&
        top.action.scopeKey === action.scopeKey &&
        win > 0 &&
        now - top.entry.timestamp <= win
      ) {
        ({ id } = top.entry);
        top.action = { ...top.action, ...action, id, undo: top.action.undo };
        top.entry = {
          ...top.entry,
          ...(action.label !== undefined && { label: action.label }),
          timestamp: now,
        };
      } else {
        id = action.id ?? `action-${(seq += 1)}`;
        pushCapped(undoStack, {
          action,
          entry: {
            id,
            ...(action.scopeKey !== undefined && { key: action.scopeKey }),
            kind: 'action',
            ...(action.label !== undefined && { label: action.label }),
            timestamp: now,
          },
        });
      }
      redoStack.length = 0;
      notify();
      return id;
    },
    redo: () => executeStack('redo'),
    remove: (id) => {
      for (const stack of [undoStack, redoStack]) {
        const idx = stack.findIndex((i) => i.entry.id === id);
        if (idx !== -1) {
          stack.splice(idx, 1);
          notify();
          return true;
        }
      }
      return false;
    },
    setActive: (key) => {
      activeKey = key;
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    undo: () => executeStack('undo'),
    undoAction: async (id) => {
      if (busy) return { handled: false, status: 'busy' };
      const idx = undoStack.findIndex((i) => i.entry.id === id);
      const item = idx !== -1 ? undoStack[idx] : undefined;
      if (!item) return { handled: false, status: 'empty' };
      const isTop = idx === undoStack.length - 1;
      busy = true;
      try {
        const result = await runAction(item, 'undo');
        if (result.status === 'blocked' || result.status === 'failed') {
          notify();
          return result;
        }
        const curIdx = undoStack.indexOf(item);
        if (curIdx !== -1) undoStack.splice(curIdx, 1);
        if (result.status === 'applied' && isTop) pushCapped(redoStack, item);
        notify();
        return result;
      } finally {
        busy = false;
      }
    },
  };
  return coordinator;
}
