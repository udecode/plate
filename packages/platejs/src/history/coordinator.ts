import type { Editor } from '../core/editor';
import { bindHistoryCoordinator } from '../core/history-coordinator-binding';
import { HistoryReplayPort, type HistoryReplayPortApi } from '../core/ports';
import type { Commit } from '../core/types';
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

function readEditorHistoryJSON(editor: Editor): HistoryJSON {
  const port = (
    editor as {
      readonly getPort?: (
        token: typeof HistoryReplayPort
      ) => SnapshotCapableHistoryPort | undefined;
    }
  ).getPort?.(HistoryReplayPort);
  return port?.toJSON ? (port.toJSON() as HistoryJSON) : EMPTY_HISTORY_JSON;
}

function restoreEditorHistorySnapshot(
  editor: Editor,
  snapshot: HistorySnapshot
): boolean {
  const port = (
    editor as {
      readonly getPort?: (
        token: typeof HistoryReplayPort
      ) => SnapshotCapableHistoryPort | undefined;
    }
  ).getPort?.(HistoryReplayPort);
  return port?.restore ? port.restore(snapshot) : false;
}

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
  readonly label?: string;
  readonly preserve?: boolean;
  readonly unsubscribe?: () => void;
}

interface InternalEntry {
  action?: HistoryCoordinatorAction;
  entry: HistoryCoordinatorEntry;
}

function isEditorLike(value: unknown): value is Editor {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Editor).subscribeCommit === 'function'
  );
}

function toHistoryPort(
  editorOrHistory: Editor | HistoryReplayPortApi | Record<string, unknown>
): HistoryReplayPortApi {
  if (
    editorOrHistory &&
    typeof (editorOrHistory as HistoryReplayPortApi).undo === 'function' &&
    typeof (editorOrHistory as HistoryReplayPortApi).redo === 'function'
  ) {
    return editorOrHistory as HistoryReplayPortApi;
  }
  const ed = editorOrHistory as any;
  const rawPort = ed?.getPort?.(HistoryReplayPort) as
    | HistoryReplayPortApi
    | undefined;
  const hist = rawPort ?? ed?.api?.history ?? ed?.history;
  return {
    canRedo: () => Boolean(hist?.canRedo?.() ?? ed?.read?.history?.canRedo?.()),
    canUndo: () => Boolean(hist?.canUndo?.() ?? ed?.read?.history?.canUndo?.()),
    clear: () => {
      hist?.clear?.();
    },
    redo: () => {
      const r = hist?.redo?.() ?? ed?.update?.history?.redo?.();
      return typeof r === 'boolean'
        ? r
        : r?.status === 'applied' || r?.status === 'pending';
    },
    undo: () => {
      const r = hist?.undo?.() ?? ed?.update?.history?.undo?.();
      return typeof r === 'boolean'
        ? r
        : r?.status === 'applied' || r?.status === 'pending';
    },
  };
}

function normalizeActionResult(
  raw: HistoryCoordinatorActionResult
): 'applied' | 'blocked' | 'skipped' {
  if (raw === 'blocked' || raw === false) return 'blocked';
  if (raw === 'skipped') return 'skipped';
  return 'applied';
}

function isRecordableEditorCommit(commit: Commit): boolean {
  if (!commit.docChanged) return false;
  const origin = commit.meta?.origin;
  if (
    origin === 'history:undo' ||
    origin === 'history:redo' ||
    origin === 'session:swap' ||
    origin === 'sync:remote' ||
    origin === 'sync:hydrate' ||
    origin === 'editor:init'
  ) {
    return false;
  }
  const rawMeta = (commit.meta ?? {}) as Record<string, unknown>;
  if (
    commit.meta?.save === false ||
    rawMeta.skipHistory === true ||
    rawMeta.history === 'skip' ||
    rawMeta.history === false
  ) {
    return false;
  }
  return commit.steps.some((s) => s.kind !== 'setSelection');
}

function mergeRetainedSnapshotIntoEditor(
  editor: Editor,
  retained: HistoryJSON
): void {
  const current = readEditorHistoryJSON(editor);
  const mergedUndos = [...retained.undos, ...current.undos];
  const mergedRedos =
    current.undos.length > 0 ? current.redos : [...retained.redos];
  restoreEditorHistorySnapshot(editor, {
    redos: mergedRedos,
    revision: 0,
    schema: retained.schema,
    undos: mergedUndos,
  });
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
  let replayingEditorKey: string | null = null;
  let seq = 0;
  let busy = false;
  const maxDepth = Math.max(1, options.maxDepth ?? 200);

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const resolveActiveScope = (): AttachedScope | null => {
    if (activeKey !== null) {
      const found = scopes.get(activeKey);
      if (found) return found;
    }
    return scopes.values().next().value ?? null;
  };

  const canTopEntryRun = (
    stack: readonly InternalEntry[],
    direction: 'redo' | 'undo'
  ): boolean => {
    if (stack.length > 0) {
      const top = stack.at(-1);
      if (!top) return false;
      if (top.entry.kind === 'action') return true;
      const { key } = top.entry;
      if (!key) return false;
      const mounted = scopes.get(key);
      if (mounted) {
        if (activeKey !== null && key !== activeKey && !options.ensureMounted) {
          return false;
        }
        return direction === 'undo'
          ? mounted.history.canUndo()
          : mounted.history.canRedo();
      }
      const snap = retainedSnapshots.get(key);
      if (snap) {
        const hasSteps =
          direction === 'undo' ? snap.undos.length > 0 : snap.redos.length > 0;
        return hasSteps && typeof options.ensureMounted === 'function';
      }
      return false;
    }
    const scope = resolveActiveScope();
    if (!scope) return false;
    return direction === 'undo'
      ? scope.history.canUndo()
      : scope.history.canRedo();
  };

  const runAction = async (
    item: InternalEntry,
    direction: 'redo' | 'undo'
  ): Promise<HistoryCoordinatorResult> => {
    if (!item.action) {
      return { entry: item.entry, handled: false, status: 'skipped' };
    }
    try {
      const res = await (direction === 'undo'
        ? item.action.undo()
        : item.action.redo());
      const status = normalizeActionResult(res);
      options.onStep?.({ direction, entry: item.entry, status });
      return {
        entry: item.entry,
        handled: status === 'applied',
        scopeId: item.entry.key,
        status,
      };
    } catch {
      options.onStep?.({ direction, entry: item.entry, status: 'failed' });
      return {
        entry: item.entry,
        handled: false,
        scopeId: item.entry.key,
        status: 'failed',
      };
    }
  };

  const runEditorStep = async (
    item: InternalEntry,
    direction: 'redo' | 'undo'
  ): Promise<HistoryCoordinatorResult> => {
    const { key } = item.entry;
    if (!key) {
      return { entry: item.entry, handled: false, status: 'skipped' };
    }
    let scope = scopes.get(key);
    if (!scope) {
      if (typeof options.ensureMounted === 'function') {
        const ensured = await options.ensureMounted(key, {
          direction,
          entry: item.entry,
        });
        if (ensured === 'revealed') {
          options.onStep?.({
            direction,
            entry: item.entry,
            status: 'revealed',
          });
          return {
            entry: item.entry,
            handled: true,
            scopeId: key,
            status: 'revealed',
          };
        }
        if ((ensured as unknown) === 'skipped') {
          return {
            entry: item.entry,
            handled: false,
            scopeId: key,
            status: 'skipped',
          };
        }
        const mounted =
          ensured === true ||
          (typeof ensured === 'object' && ensured !== null && ensured.mounted);
        if (!mounted) {
          options.onStep?.({
            direction,
            entry: item.entry,
            status: 'blocked',
          });
          return {
            entry: item.entry,
            handled: false,
            scopeId: key,
            status: 'blocked',
          };
        }
        scope = scopes.get(key);
      }
      if (!scope) {
        return {
          entry: item.entry,
          handled: false,
          scopeId: key,
          status: 'blocked',
        };
      }
    }
    if (activeKey !== null && key !== activeKey) {
      if (typeof options.ensureMounted !== 'function') {
        return {
          entry: item.entry,
          handled: false,
          scopeId: key,
          status: 'blocked',
        };
      }
      const ensured = await options.ensureMounted(key, {
        direction,
        entry: item.entry,
      });
      if (ensured === 'revealed') {
        options.onStep?.({ direction, entry: item.entry, status: 'revealed' });
        return {
          entry: item.entry,
          handled: true,
          scopeId: key,
          status: 'revealed',
        };
      }
      if (
        ensured === false ||
        (ensured as unknown) === 'blocked' ||
        (typeof ensured === 'object' && ensured !== null && !ensured.mounted)
      ) {
        options.onStep?.({ direction, entry: item.entry, status: 'blocked' });
        return {
          entry: item.entry,
          handled: false,
          scopeId: key,
          status: 'blocked',
        };
      }
    }
    replayingEditorKey = key;
    try {
      const ok =
        direction === 'undo' ? scope.history.undo() : scope.history.redo();
      const status = ok ? 'applied' : 'skipped';
      options.onStep?.({ direction, entry: item.entry, status });
      return {
        entry: item.entry,
        handled: ok,
        scopeId: key,
        status,
      };
    } catch {
      options.onStep?.({ direction, entry: item.entry, status: 'failed' });
      return {
        entry: item.entry,
        handled: false,
        scopeId: key,
        status: 'failed',
      };
    } finally {
      replayingEditorKey = null;
    }
  };

  const executeStack = async (
    direction: 'redo' | 'undo'
  ): Promise<HistoryCoordinatorResult> => {
    if (busy) return { handled: false, status: 'busy' };
    busy = true;
    const sourceStack = direction === 'undo' ? undoStack : redoStack;
    const targetStack = direction === 'undo' ? redoStack : undoStack;
    try {
      while (sourceStack.length > 0) {
        const top = sourceStack.pop();
        if (!top) break;
        const result =
          top.entry.kind === 'action'
            ? await runAction(top, direction)
            : await runEditorStep(top, direction);
        if (result.status === 'applied') {
          targetStack.push(top);
          if (targetStack.length > maxDepth) {
            targetStack.splice(0, targetStack.length - maxDepth);
          }
          notify();
          return result;
        }
        if (
          result.status === 'blocked' ||
          result.status === 'failed' ||
          result.status === 'revealed'
        ) {
          sourceStack.push(top);
          notify();
          return result;
        }
        // 'skipped': drop permanently and cascade to next entry
      }
      const scope = resolveActiveScope();
      if (!scope) {
        notify();
        return { handled: false, status: 'empty' };
      }
      replayingEditorKey = scope.key;
      try {
        const ok =
          direction === 'undo' ? scope.history.undo() : scope.history.redo();
        notify();
        return {
          handled: ok,
          scopeId: scope.key,
          status: ok ? 'applied' : 'empty',
        };
      } finally {
        replayingEditorKey = null;
      }
    } finally {
      busy = false;
    }
  };

  const coordinator: HistoryCoordinator = {
    attach: (key, editorOrHistory, attachOptions) => {
      const history = toHistoryPort(editorOrHistory);
      const editor = isEditorLike(editorOrHistory)
        ? editorOrHistory
        : undefined;
      const editorId =
        typeof (editorOrHistory as { id?: unknown })?.id === 'string'
          ? (editorOrHistory as { id: string }).id
          : undefined;

      // Restore any retained history snapshot for this key into the newly attached editor.
      const retained = retainedSnapshots.get(key);
      if (retained && editor) {
        mergeRetainedSnapshotIntoEditor(editor, retained);
      }
      retainedSnapshots.delete(key);

      // If this editor already recorded early local edits before attaching, mirror them onto the timeline.
      if (editor) {
        const existingSnap = readEditorHistoryJSON(editor);
        const alreadyOnStack = undoStack.filter(
          (item) => item.entry.kind === 'editor' && item.entry.key === key
        ).length;
        const missing = existingSnap.undos.length - alreadyOnStack;
        for (let i = 0; i < missing; i += 1) {
          seq += 1;
          undoStack.push({
            entry: {
              id: `editor-${seq}`,
              key,
              kind: 'editor',
              ...(attachOptions?.label !== undefined
                ? { label: attachOptions.label }
                : {}),
              timestamp: Date.now(),
            },
          });
        }
        if (undoStack.length > maxDepth) {
          undoStack.splice(0, undoStack.length - maxDepth);
        }
      }

      const unsubscribe = editor?.subscribeCommit((commit) => {
        if (replayingEditorKey === key) return;
        if (!isRecordableEditorCommit(commit)) return;
        const snap = readEditorHistoryJSON(editor);
        const existingCount = undoStack.filter(
          (item) => item.entry.kind === 'editor' && item.entry.key === key
        ).length;
        if (snap.undos.length > existingCount) {
          const toAdd = snap.undos.length - existingCount;
          for (let i = 0; i < toAdd; i += 1) {
            seq += 1;
            undoStack.push({
              entry: {
                id: `editor-${seq}`,
                key,
                kind: 'editor',
                ...(attachOptions?.label !== undefined
                  ? { label: attachOptions.label }
                  : {}),
                timestamp: Date.now(),
              },
            });
          }
          if (undoStack.length > maxDepth) {
            undoStack.splice(0, undoStack.length - maxDepth);
          }
          redoStack.length = 0;
          notify();
        }
      });

      const unbindCoordinator = editor
        ? bindHistoryCoordinator(editor, {
            canRedo: () => coordinator.canRedo(),
            canUndo: () => coordinator.canUndo(),
            redo: () => coordinator.redo(),
            subscribe: (listener) => coordinator.subscribe(listener),
            undo: () => coordinator.undo(),
          })
        : undefined;

      const scope: AttachedScope = {
        ...(editor !== undefined ? { editor } : {}),
        ...(editorId !== undefined ? { editorId } : {}),
        history,
        key,
        ...(attachOptions?.label !== undefined
          ? { label: attachOptions.label }
          : {}),
        ...(attachOptions?.preserve !== undefined
          ? { preserve: attachOptions.preserve }
          : {}),
        unsubscribe: () => {
          unsubscribe?.();
          unbindCoordinator?.();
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
            if (snap.undos.length > 0 || snap.redos.length > 0) {
              retainedSnapshots.set(key, snap);
            }
          } else if (!attachOptions?.preserve) {
            for (let i = undoStack.length - 1; i >= 0; i -= 1) {
              if (
                undoStack[i]?.entry.kind === 'editor' &&
                undoStack[i]?.entry.key === key
              ) {
                undoStack.splice(i, 1);
              }
            }
            for (let i = redoStack.length - 1; i >= 0; i -= 1) {
              if (
                redoStack[i]?.entry.kind === 'editor' &&
                redoStack[i]?.entry.key === key
              ) {
                redoStack.splice(i, 1);
              }
            }
          }
        }
        if (activeKey === key) {
          activeKey = scopes.keys().next().value ?? null;
        }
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
        for (let i = undoStack.length - 1; i >= 0; i -= 1) {
          if (undoStack[i]?.entry.key === key) undoStack.splice(i, 1);
        }
        for (let i = redoStack.length - 1; i >= 0; i -= 1) {
          if (redoStack[i]?.entry.key === key) redoStack.splice(i, 1);
        }
        retainedSnapshots.delete(key);
      }
      notify();
    },
    destroy: () => {
      for (const scope of scopes.values()) {
        scope.unsubscribe?.();
      }
      scopes.clear();
      retainedSnapshots.clear();
      undoStack.length = 0;
      redoStack.length = 0;
      listeners.clear();
      activeKey = null;
    },
    ensureMounted: (scopeId) =>
      Promise.resolve({
        mounted: scopes.has(scopeId),
        scopeId,
      }),
    entries: (branch = 'undo') =>
      [...(branch === 'redo' ? redoStack : undoStack)]
        .reverse()
        .map((item) => item.entry),
    getActiveKey: () => activeKey,
    getRetainedKeys: () => [...retainedSnapshots.keys()],
    ...(options.id !== undefined ? { id: options.id } : {}),
    matchesEditorId: (editorId) => {
      if (options.id !== undefined && options.id === editorId) return true;
      for (const scope of scopes.values()) {
        if (scope.editorId === editorId || scope.key === editorId) return true;
      }
      return false;
    },
    record: (action) => {
      const now = Date.now();
      const mergeKey =
        typeof action.mergeKey === 'string' && action.mergeKey.length > 0
          ? action.mergeKey
          : undefined;
      if (mergeKey && undoStack.length > 0) {
        const top = undoStack.at(-1);
        const mergeWindowMs =
          action.mergeWindowMs ?? top?.action?.mergeWindowMs ?? 500;
        if (
          top &&
          top.entry.kind === 'action' &&
          top.action &&
          top.action.mergeKey === mergeKey &&
          top.action.scopeKey === action.scopeKey &&
          mergeWindowMs > 0 &&
          now - top.entry.timestamp <= mergeWindowMs
        ) {
          top.action = {
            ...top.action,
            ...action,
            id: top.entry.id,
            redo: action.redo,
            undo: top.action.undo,
          };
          top.entry = {
            ...top.entry,
            ...(action.label !== undefined ? { label: action.label } : {}),
            timestamp: now,
          };
          redoStack.length = 0;
          notify();
          return top.entry.id;
        }
      }
      let { id } = action;
      if (id === undefined) {
        seq += 1;
        id = `action-${seq}`;
      }
      const entry: HistoryCoordinatorEntry = {
        id,
        ...(action.scopeKey !== undefined ? { key: action.scopeKey } : {}),
        kind: 'action',
        ...(action.label !== undefined ? { label: action.label } : {}),
        timestamp: now,
      };
      undoStack.push({ action, entry });
      if (undoStack.length > maxDepth) {
        undoStack.splice(0, undoStack.length - maxDepth);
      }
      redoStack.length = 0;
      notify();
      return id;
    },
    redo: () => executeStack('redo'),
    remove: (id) => {
      const uIdx = undoStack.findIndex((i) => i.entry.id === id);
      if (uIdx !== -1) {
        undoStack.splice(uIdx, 1);
        notify();
        return true;
      }
      const rIdx = redoStack.findIndex((i) => i.entry.id === id);
      if (rIdx !== -1) {
        redoStack.splice(rIdx, 1);
        notify();
        return true;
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
      if (idx === -1) return { handled: false, status: 'empty' };
      const item = undoStack[idx];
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
        if (curIdx !== -1) {
          undoStack.splice(curIdx, 1);
        }
        if (result.status === 'applied' && isTop) {
          redoStack.push(item);
          if (redoStack.length > maxDepth) {
            redoStack.splice(0, redoStack.length - maxDepth);
          }
        }
        notify();
        return result;
      } finally {
        busy = false;
      }
    },
  };
  return coordinator;
}
