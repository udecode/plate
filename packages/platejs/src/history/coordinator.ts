import type { Editor } from '../core/editor-types';
import { bindHistoryCoordinator } from '../core/history-coordinator-binding';
import { isObj } from '../core/plugin-utils';
import { HistoryReplayPort, type HistoryReplayPortApi } from '../core/ports';
import {
  History,
  isAttachableEditor,
  isRecordableEditorCommit,
  restoreEditorHistorySnapshot,
  toHistoryPort,
} from './snapshot';
import {
  createListenerBus,
  type HistoryCoordinator,
  type HistoryCoordinatorAction,
  type HistoryCoordinatorEntry,
  type HistoryCoordinatorOptions,
  type HistoryCoordinatorResult,
  type HistoryCoordinatorStepEvent,
  type HistoryJSON,
} from './types';

export type {
  HistoryCoordinator,
  HistoryCoordinatorAction,
  HistoryCoordinatorActionResult,
  HistoryCoordinatorAttachOptions,
  HistoryCoordinatorEnsureMountedInfo,
  HistoryCoordinatorEnsureMountedResult,
  HistoryCoordinatorEntry,
  HistoryCoordinatorOptions,
  HistoryCoordinatorReplayOptions,
  HistoryCoordinatorResult,
  HistoryCoordinatorStepEvent,
} from './types';

interface AttachedScope {
  readonly editorId?: string;
  readonly history: HistoryReplayPortApi;
  readonly key: string;
  readonly unsubscribe?: () => void;
}

interface InternalEntry {
  action?: HistoryCoordinatorAction;
  entry: HistoryCoordinatorEntry;
}

/** Creates a history coordinator that synchronizes undo/redo across multiple scopes. */
export function createHistoryCoordinator(
  options: HistoryCoordinatorOptions = {}
): HistoryCoordinator {
  const scopes = new Map<string, AttachedScope>();
  const retainedSnapshots = new Map<string, HistoryJSON>();
  const undoStack: InternalEntry[] = [];
  const redoStack: InternalEntry[] = [];
  const bus = createListenerBus<[]>();
  let activeKey: string | null = null;
  let replayingKey: string | null = null;
  let seq = 0;
  let busy = false;
  const maxDepth = Math.max(1, options.maxDepth ?? 200);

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
      editor.getPort(HistoryReplayPort)?.getSnapshot?.().undos.length ??
      History.toJSON(editor).undos.length;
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
    const ensured: unknown = await options.ensureMounted(key, {
      direction: dir,
      entry,
    });
    if (ensured === 'revealed') return stepResult(entry, 'revealed', key, dir);
    if (allowSkipped && ensured === 'skipped') {
      return stepResult(entry, 'skipped', key);
    }
    const mountedObj = isObj(ensured) ? ensured.mounted : null;
    const ok = allowSkipped
      ? ensured === true || mountedObj === true
      : ensured !== false && ensured !== 'blocked' && mountedObj !== false;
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
          bus.notify();
          return result;
        }
        if (result.status !== 'skipped') {
          src.push(top);
          bus.notify();
          return result;
        }
      }
      const scope = activeScope();
      if (!scope) {
        bus.notify();
        return { handled: false, status: 'empty' };
      }
      const ok = replayScope(scope, dir);
      bus.notify();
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
      const editor = isAttachableEditor(editorOrHistory)
        ? editorOrHistory
        : undefined;
      const rawId = isObj(editorOrHistory) ? editorOrHistory.id : undefined;
      const retained = retainedSnapshots.get(key);
      if (retained && editor) {
        const cur = History.toJSON(editor);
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
          bus.notify();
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
      bus.notify();
      return () => {
        scope.unsubscribe?.();
        if (scopes.get(key) === scope) {
          scopes.delete(key);
          if (attachOptions?.preserve && editor) {
            const snap = History.toJSON(editor);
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
        bus.notify();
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
      bus.notify();
    },
    destroy: () => {
      for (const s of scopes.values()) s.unsubscribe?.();
      scopes.clear();
      retainedSnapshots.clear();
      undoStack.length = 0;
      redoStack.length = 0;
      bus.clear();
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
      bus.notify();
      return id;
    },
    redo: () => executeStack('redo'),
    remove: (id) => {
      for (const stack of [undoStack, redoStack]) {
        const idx = stack.findIndex((i) => i.entry.id === id);
        if (idx !== -1) {
          stack.splice(idx, 1);
          bus.notify();
          return true;
        }
      }
      return false;
    },
    setActive: (key) => {
      activeKey = key;
      bus.notify();
    },
    subscribe: bus.subscribe,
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
          bus.notify();
          return result;
        }
        const curIdx = undoStack.indexOf(item);
        if (curIdx !== -1) undoStack.splice(curIdx, 1);
        if (result.status === 'applied' && isTop) pushCapped(redoStack, item);
        bus.notify();
        return result;
      } finally {
        busy = false;
      }
    },
  };
  return coordinator;
}
