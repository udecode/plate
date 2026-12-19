import React, {
  createContext,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  AuthoredPolicyPort,
  type Editor,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  type Range,
  sameValue,
} from '../../../core';
import {
  createLocalWriteQueue,
  type DocHandleSnapshot,
  type DocId,
  type DocSummary,
  type DocumentHistoryEffectHandler,
  type DocUrl,
  type ShapeSpec,
  type Workspace,
  type WorkspaceGraphReader,
  type WorkspaceOpenOptions,
  type WorkspaceShapeSnapshot,
  type WorkspaceShapeSubscription,
  type WorkspaceSyncApiLike,
  type WorkspaceSyncStatusLike,
} from '../../../workspace';
import type {
  MultiBuffer,
  MultiBufferExcerpt,
  MultiBufferSnapshot,
} from '../../../workspace/multibuffer';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionHost,
  WorkspaceTransclusionSnapshot,
} from '../../../workspace/transclusion';
import {
  type CreateEditorOptions,
  EditorRoot,
  useCreateEditor,
  useIsomorphicLayoutEffect,
  useOptionalEditor,
} from '../../react';

export const DEFAULT_WORKSPACE_TREE_DND_ATTRIBUTES = Object.freeze({
  'data-workspace-tree-dnd': 'true',
});

export const WORKSPACE_LOADING_EDITOR_ID = 'loading-shell';

const WorkspaceContext = createContext<Workspace | null>(null);
const WorkspaceTransclusionHostContext =
  createContext<WorkspaceTransclusionHost | null>(null);

/** Provides a Workspace instance and optional transclusion host via React context. */
export function WorkspaceProvider<TEditor = Editor>({
  children,
  transclusionHost,
  workspace,
}: {
  readonly children?: ReactNode;
  readonly transclusionHost?: WorkspaceTransclusionHost | null;
  readonly workspace: Workspace<TEditor>;
}): ReactElement {
  const inner =
    transclusionHost !== undefined
      ? React.createElement(
          WorkspaceTransclusionHostContext.Provider,
          { value: transclusionHost },
          children
        )
      : children;
  return React.createElement(
    WorkspaceContext.Provider,
    { value: workspace as unknown as Workspace },
    inner
  );
}

/** Returns the Workspace instance from the nearest WorkspaceProvider. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) {
    throw new Error(
      'useWorkspace must be called inside a <WorkspaceProvider>.'
    );
  }
  return workspace;
}

const emptySubscribe = (_listener: () => void) => () => {};

/** Subscribes to a workspace document handle snapshot by ID or URL. */
export function useDocHandle<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  idOrUrl: DocId | DocUrl | null | undefined,
  options?: Readonly<{
    autoOpen?: boolean;
    resolve?: WorkspaceOpenOptions['resolve'];
  }>
): DocHandleSnapshot<TEditor> | null {
  const handle = idOrUrl ? workspace.doc(idOrUrl) : null;
  const autoOpen = options?.autoOpen ?? false;
  const resolveOpt = options?.resolve;

  useEffect(() => {
    if (!autoOpen || !idOrUrl) return;
    void workspace.open(
      idOrUrl,
      resolveOpt ? { resolve: resolveOpt } : undefined
    );
  }, [autoOpen, idOrUrl, resolveOpt, workspace]);

  const lastSnapRef = useRef<{
    dirty: boolean;
    handle: typeof handle;
    rawSnapshot: DocHandleSnapshot<TEditor> | null;
    snapshot: DocHandleSnapshot<TEditor> | null;
  }>({ dirty: false, handle: null, rawSnapshot: null, snapshot: null });

  const subscribe = useCallback(
    (onChange: () => void) =>
      handle ? handle.subscribe(onChange) : emptySubscribe(onChange),
    [handle]
  );
  const getSnapshot = useCallback(() => {
    if (!handle) {
      lastSnapRef.current = {
        dirty: false,
        handle: null,
        rawSnapshot: null,
        snapshot: null,
      };
      return null;
    }
    const next = handle.snapshot();
    const dirty = handle.isDirty();
    const prev = lastSnapRef.current;
    if (
      prev.handle === handle &&
      prev.snapshot !== null &&
      prev.dirty === dirty &&
      (prev.rawSnapshot === next ||
        (prev.snapshot.status === next.status &&
          prev.snapshot.editor === next.editor &&
          prev.snapshot.summary === next.summary))
    ) {
      return prev.snapshot;
    }
    const returned = Object.is(next, prev.snapshot)
      ? Object.freeze({ ...next })
      : next;
    lastSnapRef.current = {
      dirty,
      handle,
      rawSnapshot: next,
      snapshot: returned,
    };
    return returned;
  }, [handle]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to workspace revisions and returns the current document graph reader. */
export function useWorkspaceGraph<TEditor = Editor>(
  workspace: Workspace<TEditor>
): WorkspaceGraphReader {
  const subscribe = useCallback(
    (onChange: () => void) => workspace.subscribe(onChange),
    [workspace]
  );
  const getSnapshot = useCallback(() => workspace.revision(), [workspace]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return workspace.graph;
}

const EMPTY_SHAPE_DOCS: readonly DocSummary[] = Object.freeze([]);
const INITIAL_SHAPE_SNAPSHOT: WorkspaceShapeSnapshot = Object.freeze({
  cursor: null,
  docs: EMPTY_SHAPE_DOCS,
  status: 'connecting' as const,
});

const shapeFilterFnIds = new WeakMap<(...args: never[]) => unknown, number>();
let nextShapeFilterFnId = 1;

function serializeShapeValue(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'num:NaN';
    if (!Number.isFinite(value)) {
      return value > 0 ? 'num:Inf' : 'num:-Inf';
    }
    if (Object.is(value, -0)) return 'num:-0';
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') return `bigint:${value.toString()}`;
  if (typeof value === 'symbol') return `sym:${String(value)}`;
  if (typeof value === 'function') {
    const fn = value as (...args: never[]) => unknown;
    let id = shapeFilterFnIds.get(fn);
    if (id === undefined) {
      id = nextShapeFilterFnId;
      nextShapeFilterFnId += 1;
      shapeFilterFnIds.set(fn, id);
    }
    return `fn:${id}`;
  }
  if (typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? 'date:NaN' : `date:${time}`;
  }
  if (value instanceof RegExp) {
    return `re:${JSON.stringify(value.source)}/${value.flags}`;
  }
  if (seen.has(value)) return '"[cycle]"';
  seen.add(value);
  try {
    if (value instanceof Set) {
      const items = [...value]
        .map((item) => serializeShapeValue(item, seen))
        .sort();
      return `set:[${items.join(',')}]`;
    }
    if (value instanceof Map) {
      const entries = [...value.entries()]
        .map(
          ([k, v]) =>
            `${serializeShapeValue(k, seen)}=>${serializeShapeValue(v, seen)}`
        )
        .sort();
      return `map:[${entries.join(',')}]`;
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => serializeShapeValue(item, seen)).join(',')}]`;
    }
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const parts: string[] = [];
    for (const key of keys) {
      if (rec[key] === undefined) continue;
      parts.push(
        `${JSON.stringify(key)}:${serializeShapeValue(rec[key], seen)}`
      );
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

function sameShapeSnapshot(
  a: WorkspaceShapeSnapshot,
  b: WorkspaceShapeSnapshot
): boolean {
  if (a === b) return true;
  if (a.status !== b.status) return false;
  if (!sameValue(a.cursor, b.cursor)) return false;
  if (a.docs === b.docs) return true;
  if (a.docs.length !== b.docs.length) return false;
  for (let i = 0; i < a.docs.length; i += 1) {
    if (a.docs[i] !== b.docs[i] && !sameValue(a.docs[i], b.docs[i])) {
      return false;
    }
  }
  return true;
}

/** Subscribes to a reactive query shape over workspace documents. */
export function useWorkspaceShape<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  spec: ShapeSpec
): WorkspaceShapeSnapshot {
  const specKey = serializeShapeValue(spec, new WeakSet());
  const [specEntry, setSpecEntry] = useState<{
    readonly key: string;
    readonly spec: ShapeSpec;
  }>(() => ({ key: specKey, spec }));
  if (specEntry.key !== specKey) {
    setSpecEntry({ key: specKey, spec });
  }
  const stableSpec = specEntry.key === specKey ? specEntry.spec : spec;

  const subEntryRef = useRef<{
    readonly specKey: string;
    readonly sub: WorkspaceShapeSubscription;
    readonly workspace: Workspace<TEditor>;
  } | null>(null);
  const snapEntryRef = useRef<{
    readonly snapshot: WorkspaceShapeSnapshot;
    readonly specKey: string;
    readonly workspace: Workspace<TEditor>;
  }>({
    snapshot: INITIAL_SHAPE_SNAPSHOT,
    specKey,
    workspace,
  });
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const sub = workspace.subscribeShape(stableSpec);
      const entry = { specKey, sub, workspace };
      subEntryRef.current = entry;
      const initial = sub.snapshot();
      const prev = snapEntryRef.current;
      const changed =
        prev.workspace !== workspace ||
        prev.specKey !== specKey ||
        !sameShapeSnapshot(prev.snapshot, initial);
      if (changed) {
        snapEntryRef.current = { snapshot: initial, specKey, workspace };
      }
      const unsubscribe = sub.subscribe(() => {
        const updated = sub.snapshot();
        const cur = snapEntryRef.current;
        if (
          cur.workspace !== workspace ||
          cur.specKey !== specKey ||
          !sameShapeSnapshot(cur.snapshot, updated)
        ) {
          snapEntryRef.current = { snapshot: updated, specKey, workspace };
          onStoreChange();
        }
      });
      if (changed) {
        onStoreChange();
      }
      return () => {
        unsubscribe();
        if (subEntryRef.current === entry) {
          subEntryRef.current = null;
          snapEntryRef.current = {
            snapshot: INITIAL_SHAPE_SNAPSHOT,
            specKey,
            workspace,
          };
        }
        sub.close();
      };
    },
    [specKey, stableSpec, workspace]
  );
  const getSnapshot = useCallback(() => {
    const activeSub = subEntryRef.current;
    if (
      !activeSub ||
      activeSub.workspace !== workspace ||
      activeSub.specKey !== specKey
    ) {
      return INITIAL_SHAPE_SNAPSHOT;
    }
    const live = activeSub.sub.snapshot();
    const prev = snapEntryRef.current;
    if (
      prev.workspace === workspace &&
      prev.specKey === specKey &&
      sameShapeSnapshot(prev.snapshot, live)
    ) {
      return prev.snapshot;
    }
    snapEntryRef.current = { snapshot: live, specKey, workspace };
    return live;
  }, [specKey, workspace]);
  const getServerSnapshot = useCallback(() => INITIAL_SHAPE_SNAPSHOT, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** Fallback renderer invoked for unrecognized document element types. */
export type RenderUnknownElementRenderer = (props: any) => ReactNode;

/** Imperative flush and status subscription handle for saving a workspace page. */
export type WorkspacePageSaveHandle = Readonly<{
  flush: () => void;
  isSaving: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

/** Coordinator interface attaching document editors to shared workspace undo history. */
export type WorkspaceHistoryCoordinatorLike = Readonly<{
  attach: (
    key: string,
    target: Editor | HistoryReplayPortApi,
    options?: { preserve?: boolean }
  ) => () => void;
  getRetainedKeys?: () => readonly string[];
}>;

/** Connection, lock, and read-only flags for a synced workspace document. */
export type WorkspaceDocumentSyncState = Readonly<{
  effectiveReadOnly: boolean;
  shouldEvictToken: boolean;
  sseStopped: boolean;
  syncConnected: boolean;
  syncLocked: boolean;
}>;

export type WorkspaceSyncSessionState = WorkspaceDocumentSyncState &
  Readonly<{
    markRevoked: () => void;
    onValueChange: () => void;
    roomCaughtUp: boolean;
    valueVersion: number;
  }>;

export type WorkspaceEditorShellLocalSaveOptions<TSnapshot, TResult> =
  Readonly<{
    debounceMs?: number;
    enabled: boolean;
    onAfterSave?: (result: TResult, snapshot: TSnapshot) => void;
    onError?: (error: unknown) => void;
    readSnapshot: () => TSnapshot | null;
    registerSaveHandle?: (
      editor: Editor,
      handle: WorkspacePageSaveHandle
    ) => () => void;
    registerSettle?: (
      documentId: string,
      settle: () => Promise<void>
    ) => () => void;
    save: (snapshot: TSnapshot) => Promise<TResult | null | undefined>;
  }>;

export type WorkspaceEditorShellHistoryOptions = Readonly<{
  effects: readonly DocumentHistoryEffectHandler[];
  getCoordinator: () => WorkspaceHistoryCoordinatorLike;
  onRegisterActiveEditor?: (
    documentId: string | undefined,
    editor: Editor
  ) => (() => void) | void;
  placeholderEditorId?: string;
}>;

export type WorkspaceEditorShellRoomEventsOptions = Readonly<{
  isPendingDocument?: () => boolean;
  subscribe: (
    params: Readonly<{
      documentId: string;
      editor: Editor;
      onRevoked: () => void;
    }>
  ) => (() => void) | void;
  subscribePending?: (listener: () => void) => () => void;
}>;

export type WorkspaceEditorShellProps<
  TSnapshot = unknown,
  TResult = unknown,
> = Readonly<{
  attachRoomLifecycle?: () => () => void;
  baseReadOnly?: boolean;
  children?: ReactNode;
  className?: string;
  documentId?: string;
  editor?: Editor;
  history?: WorkspaceEditorShellHistoryOptions;
  localSave?: WorkspaceEditorShellLocalSaveOptions<TSnapshot, TResult>;
  onBaselineSync?: (editor: Editor) => void;
  onEvictSyncToken?: () => void;
  onRegisterEditor?: (editor: Editor) => (() => void) | void;
  onScopedDocumentEffect?: (documentId: string) => (() => void) | void;
  renderUnknownElement?: RenderUnknownElementRenderer;
  renderWrapper?: (
    args: Readonly<{
      children: ReactNode;
      session: WorkspaceSyncSessionState;
    }>
  ) => ReactNode;
  roomEvents?: WorkspaceEditorShellRoomEventsOptions;
  setAuthoredIntent?: (editor: Editor, intent: 'edit' | 'propose') => void;
  status?: WorkspaceSyncStatusLike | null;
  sync?: WorkspaceSyncApiLike;
  syncEnabled?: boolean;
  unsavedChecks?: ReadonlyArray<() => boolean>;
  useUnsavedNavigationGuard?: (hasUnsaved: () => boolean) => void;
}> &
  Omit<HTMLAttributes<HTMLDivElement>, 'children'>;

const PLACEHOLDER_PLUGINS: readonly any[] = Object.freeze([]);
const EMPTY_DEPS: readonly unknown[] = Object.freeze([]);
const EMPTY_EFFECTS: readonly DocumentHistoryEffectHandler[] = Object.freeze(
  []
);
const EMPTY_UNSAVED_CHECKS: ReadonlyArray<() => boolean> = Object.freeze([]);
const RETURN_FALSE = () => false;
const RETURN_NULL = () => null;
const NOOP_SAVE = () => Promise.resolve(null);
const NOOP_UNSAVED_GUARD = (_hasUnsaved: () => boolean) => {};

function defaultSetAuthoredIntent(
  editor: Editor,
  intent: 'edit' | 'propose'
): void {
  const port = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly setMode?: (mode: 'editing' | 'suggesting') => void;
        readonly setViewMode?: (mode: 'accepted' | 'proposed' | 'raw') => void;
      }
    | undefined;
  if (!port) return;
  port.setViewMode?.('raw');
  port.setMode?.(intent === 'propose' ? 'suggesting' : 'editing');
}

function computeDocumentSyncState({
  baseReadOnly,
  documentId,
  revokedDocumentId,
  roomCaughtUp,
  status,
  syncEnabled,
}: Readonly<{
  baseReadOnly: boolean;
  documentId?: string;
  revokedDocumentId?: string | null;
  roomCaughtUp: boolean;
  status?: WorkspaceSyncStatusLike | null;
  syncEnabled: boolean;
}>): WorkspaceDocumentSyncState {
  const connection = status?.connection;
  const sseStopped =
    connection === 'stopped' ||
    (documentId !== undefined && revokedDocumentId === documentId);
  const syncLocked =
    syncEnabled &&
    (!status ||
      connection === 'opening' ||
      connection === 'stopped' ||
      status.access === 'read');
  const effectiveReadOnly = baseReadOnly || syncLocked;
  const syncConnected =
    !syncEnabled ||
    (roomCaughtUp &&
      connection === 'connected' &&
      status?.unsent === 0 &&
      !effectiveReadOnly);
  const shouldEvictToken =
    connection === 'stopped' &&
    (status?.stoppedReason === 'auth' || status?.stoppedReason === 'room');

  return {
    effectiveReadOnly,
    shouldEvictToken,
    sseStopped,
    syncConnected,
    syncLocked,
  };
}

function attachSyncedEditorHistory({
  coordinator,
  documentId,
  editor,
  sync,
}: Readonly<{
  coordinator: WorkspaceHistoryCoordinatorLike;
  documentId: string;
  editor: Editor;
  sync?: WorkspaceSyncApiLike;
}>): () => void {
  const attachToCoordinator = (): (() => void) => {
    const port = editor.getPort(HistoryReplayPort);
    if (typeof coordinator.getRetainedKeys === 'function') {
      return coordinator.attach(documentId, editor, { preserve: true });
    }
    return coordinator.attach(documentId, port ?? editor, { preserve: true });
  };

  const hasLiveHistory = (): boolean => {
    const port = editor.getPort(HistoryReplayPort);
    return Boolean(port && (port.canUndo() || port.canRedo()));
  };

  const retainedKeys = coordinator.getRetainedKeys?.() ?? [];
  if (
    !sync?.status ||
    !sync.subscribeStatus ||
    !sync.whenSynced ||
    !retainedKeys.includes(documentId) ||
    hasLiveHistory()
  ) {
    return attachToCoordinator();
  }

  let disposed = false;
  let detachCoordinator: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  let unsubscribeCommit: (() => void) | null = null;
  let waitingSynced = false;

  const stopWatchers = () => {
    unsubscribeStatus?.();
    unsubscribeStatus = null;
    unsubscribeCommit?.();
    unsubscribeCommit = null;
  };

  const attachNow = () => {
    if (disposed || detachCoordinator) return;
    stopWatchers();
    detachCoordinator = attachToCoordinator();
  };

  const checkSync = () => {
    if (disposed || detachCoordinator || !sync.status || !sync.whenSynced) {
      return;
    }
    const { connection } = sync.status();
    if (connection === 'offline') {
      attachNow();
      return;
    }
    if (connection === 'connected' && !waitingSynced) {
      waitingSynced = true;
      sync.whenSynced().then(
        () => {
          waitingSynced = false;
          if (!disposed && sync.status?.().connection === 'connected') {
            attachNow();
          }
        },
        () => {
          waitingSynced = false;
          if (!disposed && sync.status?.().connection === 'offline') {
            attachNow();
          }
        }
      );
    }
  };

  unsubscribeCommit = editor.subscribeCommit((commit) => {
    const origin = commit.meta.origin ?? '';
    if (
      origin !== 'sync:remote' &&
      commit.meta.save !== false &&
      hasLiveHistory()
    ) {
      attachNow();
    }
  });
  unsubscribeStatus = sync.subscribeStatus(checkSync);
  checkSync();

  return () => {
    disposed = true;
    stopWatchers();
    detachCoordinator?.();
    detachCoordinator = null;
  };
}

export function useWorkspaceLocalSave<TSnapshot, TResult>({
  debounceMs = 350,
  documentId,
  editor,
  enabled,
  onAfterSave,
  onError,
  readSnapshot,
  registerSaveHandle,
  registerSettle,
  save,
}: Readonly<{
  debounceMs?: number;
  documentId?: string;
  editor: Editor;
  enabled: boolean;
  onAfterSave?: (result: TResult, snapshot: TSnapshot) => void;
  onError?: (error: unknown) => void;
  readSnapshot: () => TSnapshot | null;
  registerSaveHandle?: (
    editor: Editor,
    handle: WorkspacePageSaveHandle
  ) => () => void;
  registerSettle?: (
    documentId: string,
    settle: () => Promise<void>
  ) => () => void;
  save: (snapshot: TSnapshot) => Promise<TResult | null | undefined>;
}>): Readonly<{
  flush: () => void;
  schedule: () => void;
}> {
  const [saver] = useState(() => {
    let callbacks = {
      debounceMs,
      documentId,
      editor,
      enabled,
      onAfterSave,
      onError,
      readSnapshot,
      save,
    };
    const queue = createLocalWriteQueue();
    const listeners = new Set<() => void>();
    let lastQueued: Promise<void> = Promise.resolve();
    let pendingSaves = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const notify = () => {
      for (const listener of [...listeners]) listener();
    };
    const notifyDeferred = () => {
      queueMicrotask(notify);
    };
    const isSaving = () => timer !== null || pendingSaves > 0;
    const cancelTimer = (deferNotify = false) => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
        if (deferNotify) notifyDeferred();
        else notify();
      }
    };
    const persistNow = (
      activeCallbacks = callbacks,
      deferNotify = false
    ): Promise<void> => {
      const emit = deferNotify ? notifyDeferred : notify;
      if (!activeCallbacks.documentId) {
        emit();
        return Promise.resolve();
      }
      const {
        onAfterSave: currentOnAfterSave,
        onError: currentOnError,
        readSnapshot: currentReadSnapshot,
        save: currentSave,
      } = activeCallbacks;
      let snapshot: TSnapshot | null;
      try {
        snapshot = currentReadSnapshot();
      } catch (error: unknown) {
        emit();
        if (currentOnError) {
          if (deferNotify) {
            queueMicrotask(() => {
              currentOnError(error);
            });
          } else {
            currentOnError(error);
          }
        }
        return Promise.resolve();
      }
      if (snapshot === null) {
        emit();
        return Promise.resolve();
      }
      pendingSaves += 1;
      emit();
      const next = queue
        .enqueue(async () => {
          const result = await currentSave(snapshot);
          if (result != null) {
            currentOnAfterSave?.(result, snapshot);
          }
        })
        .catch((error: unknown) => {
          currentOnError?.(error);
        })
        .finally(() => {
          pendingSaves = Math.max(0, pendingSaves - 1);
          notify();
        });
      lastQueued = next;
      return next;
    };
    const persistBackground = (
      activeCallbacks = callbacks,
      deferNotify = false
    ) => {
      void persistNow(activeCallbacks, deferNotify);
    };
    const schedule = () => {
      if (!callbacks.enabled || !callbacks.documentId) {
        cancelTimer();
        return;
      }
      const hadTimer = timer !== null;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        persistBackground();
      }, callbacks.debounceMs);
      if (!hadTimer) notify();
    };
    const flush = (activeCallbacks = callbacks, deferNotify = false) => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
        persistBackground(activeCallbacks, deferNotify);
      }
    };
    const cancelTimerIfCurrent = (
      targetDocId: string | undefined,
      targetEditor: Editor
    ) => {
      if (
        callbacks.documentId === targetDocId &&
        callbacks.editor === targetEditor
      ) {
        cancelTimer();
      }
    };
    const flushIfCurrent = (targetDocId: string, targetEditor: Editor) => {
      if (
        callbacks.documentId === targetDocId &&
        callbacks.editor === targetEditor
      ) {
        flush(callbacks);
      }
    };
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    const whenSettled = async () => {
      flush();
      await lastQueued;
    };
    return {
      cancelTimer,
      cancelTimerIfCurrent,
      flush: () => flush(),
      flushIfCurrent,
      handle: { flush: () => flush(), isSaving, subscribe },
      schedule,
      updateCallbacks: (next: typeof callbacks) => {
        const prior = callbacks;
        const switchedDoc =
          prior.documentId !== next.documentId || prior.editor !== next.editor;
        const disabled = prior.enabled && !next.enabled;
        if ((switchedDoc || disabled) && timer !== null) {
          flush(prior, true);
        }
        callbacks = next;
        if (!next.enabled || !next.documentId) {
          cancelTimer(true);
        }
      },
      whenSettled,
    };
  });

  useInsertionEffect(() => {
    saver.updateCallbacks({
      debounceMs,
      documentId,
      editor,
      enabled,
      onAfterSave,
      onError,
      readSnapshot,
      save,
    });
  }, [
    debounceMs,
    documentId,
    editor,
    enabled,
    onAfterSave,
    onError,
    readSnapshot,
    save,
    saver,
  ]);

  useEffect(() => {
    if (!enabled || !documentId || !registerSaveHandle) return undefined;
    return registerSaveHandle(editor, saver.handle);
  }, [documentId, editor, enabled, registerSaveHandle, saver]);

  useEffect(() => {
    if (!enabled || !documentId || !registerSettle) return undefined;
    return registerSettle(documentId, saver.whenSettled);
  }, [documentId, enabled, registerSettle, saver]);

  useEffect(() => {
    if (!enabled || !documentId) {
      saver.cancelTimerIfCurrent(documentId, editor);
      return () => {
        saver.cancelTimerIfCurrent(documentId, editor);
      };
    }
    return () => {
      saver.flushIfCurrent(documentId, editor);
      saver.cancelTimerIfCurrent(documentId, editor);
    };
  }, [documentId, editor, enabled, saver]);

  useEffect(
    () => () => {
      saver.cancelTimer();
    },
    [saver]
  );

  return useMemo(
    () => ({ flush: saver.flush, schedule: saver.schedule }),
    [saver]
  );
}

export function useWorkspaceSyncSession({
  attachRoomLifecycle,
  baseReadOnly,
  documentId,
  editor,
  onEvictSyncToken,
  onLocalValueChange,
  onRegisterEditor,
  onScopedDocumentEffect,
  status,
  sync,
  syncEnabled,
}: Readonly<{
  attachRoomLifecycle?: () => () => void;
  baseReadOnly: boolean;
  documentId?: string;
  editor: Editor;
  onEvictSyncToken?: () => void;
  onLocalValueChange?: () => void;
  onRegisterEditor?: (editor: Editor) => (() => void) | void;
  onScopedDocumentEffect?: (documentId: string) => (() => void) | void;
  status?: WorkspaceSyncStatusLike | null;
  sync?: WorkspaceSyncApiLike;
  syncEnabled: boolean;
}>): WorkspaceSyncSessionState {
  const [valueVersion, setValueVersion] = useState(0);
  const [sessionState, setSessionState] = useState<{
    documentId: string | undefined;
    editor: Editor;
    revokedDocumentId: string | null;
    roomCaughtUp: boolean;
  }>({
    documentId,
    editor,
    revokedDocumentId: null,
    roomCaughtUp: false,
  });

  if (
    sessionState.documentId !== documentId ||
    sessionState.editor !== editor
  ) {
    setSessionState({
      documentId,
      editor,
      revokedDocumentId: null,
      roomCaughtUp: false,
    });
  }

  const roomCaughtUp =
    sessionState.documentId === documentId && sessionState.editor === editor
      ? sessionState.roomCaughtUp
      : false;
  const revokedDocumentId =
    sessionState.documentId === documentId && sessionState.editor === editor
      ? sessionState.revokedDocumentId
      : null;

  const syncState = computeDocumentSyncState({
    baseReadOnly,
    documentId,
    revokedDocumentId,
    roomCaughtUp,
    status,
    syncEnabled,
  });

  useEffect(() => {
    if (
      roomCaughtUp ||
      status?.connection !== 'connected' ||
      !syncEnabled ||
      !sync?.whenSynced
    ) {
      return undefined;
    }
    let active = true;
    sync.whenSynced().then(
      () => {
        if (!active) return;
        setSessionState((prev) =>
          prev.documentId === documentId && prev.editor === editor
            ? { ...prev, roomCaughtUp: true }
            : prev
        );
      },
      () => {}
    );
    return () => {
      active = false;
    };
  }, [documentId, editor, roomCaughtUp, status?.connection, sync, syncEnabled]);

  useEffect(() => {
    if (!documentId || !syncEnabled || !attachRoomLifecycle) return undefined;
    return attachRoomLifecycle();
  }, [attachRoomLifecycle, documentId, syncEnabled]);

  useEffect(() => {
    if (!documentId || !syncState.shouldEvictToken) return;
    onEvictSyncToken?.();
  }, [documentId, onEvictSyncToken, syncState.shouldEvictToken]);

  useEffect(() => onRegisterEditor?.(editor), [editor, onRegisterEditor]);

  useEffect(() => {
    if (!documentId || !onScopedDocumentEffect) return undefined;
    return onScopedDocumentEffect(documentId);
  }, [documentId, onScopedDocumentEffect]);

  const onLocalValueChangeRef = useRef(onLocalValueChange);
  useEffect(() => {
    onLocalValueChangeRef.current = onLocalValueChange;
  }, [onLocalValueChange]);

  return {
    ...syncState,
    markRevoked: () => {
      if (!documentId) return;
      setSessionState((prev) =>
        prev.documentId === documentId && prev.editor === editor
          ? { ...prev, revokedDocumentId: documentId }
          : prev
      );
    },
    onValueChange: () => {
      setValueVersion((version) => version + 1);
      onLocalValueChangeRef.current?.();
    },
    roomCaughtUp,
    valueVersion,
  };
}

export function WorkspacePlaceholderPlate({
  children,
  editorId = WORKSPACE_LOADING_EDITOR_ID,
  editorOptions,
  renderUnknownElement,
}: Readonly<{
  children?: ReactNode;
  editorId?: string;
  editorOptions?: CreateEditorOptions;
  renderUnknownElement?: RenderUnknownElementRenderer;
}>): ReactElement {
  const editor = useCreateEditor({
    id: editorId,
    plugins: PLACEHOLDER_PLUGINS,
    ...editorOptions,
  });

  return React.createElement(
    EditorRoot,
    {
      editor,
      readOnly: true,
      ...(renderUnknownElement ? { renderUnknownElement } : {}),
    },
    children
  );
}

export function WorkspaceReadOnlyPlate({
  children,
  deps = EMPTY_DEPS,
  editorId,
  editorOptions,
  initialValue,
  plugins,
  renderUnknownElement,
  value,
}: Readonly<{
  children?: ReactNode;
  deps?: readonly unknown[];
  editorId?: string;
  editorOptions?: CreateEditorOptions;
  initialValue?: CreateEditorOptions['initialValue'];
  plugins?: CreateEditorOptions['plugins'];
  renderUnknownElement?: RenderUnknownElementRenderer;
  value?: CreateEditorOptions['value'];
}>): ReactElement {
  const mergedOptions: CreateEditorOptions = {
    ...(editorId !== undefined ? { id: editorId } : {}),
    ...(initialValue !== undefined ? { initialValue } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(value !== undefined ? { value } : {}),
    ...editorOptions,
  };
  const editor = useCreateEditor(mergedOptions, deps);

  return React.createElement(
    EditorRoot,
    {
      editor,
      readOnly: true,
      ...(renderUnknownElement ? { renderUnknownElement } : {}),
    },
    children
  );
}

export function WorkspaceAuthoredAccessSync({
  access,
  editor: explicitEditor,
  setIntent = defaultSetAuthoredIntent,
  syncEnabled = true,
}: Readonly<{
  access?: string;
  editor?: Editor | null;
  setIntent?: (editor: Editor, intent: 'edit' | 'propose') => void;
  syncEnabled?: boolean;
}>): null {
  const ctxEditor = useOptionalEditor();
  const editor = explicitEditor ?? ctxEditor;
  const forcedProposeRef = useRef(false);
  const setIntentRef = useRef(setIntent);

  useEffect(() => {
    setIntentRef.current = setIntent;
  }, [setIntent]);

  useEffect(() => {
    if (!syncEnabled || !editor) return;

    if (access === 'suggest') {
      forcedProposeRef.current = true;
      setIntentRef.current(editor, 'propose');
    } else if (forcedProposeRef.current && access === 'edit') {
      forcedProposeRef.current = false;
      setIntentRef.current(editor, 'edit');
    }
  }, [access, editor, syncEnabled]);

  return null;
}

export function WorkspaceHistoryBridge({
  documentId,
  editor: explicitEditor,
  effectiveReadOnly = false,
  effects = EMPTY_EFFECTS,
  getCoordinator,
  onRegisterActiveEditor,
  placeholderEditorId,
  sync,
}: Readonly<{
  documentId?: string;
  editor?: Editor | null;
  effectiveReadOnly?: boolean;
  effects?: readonly DocumentHistoryEffectHandler[];
  getCoordinator?: () => WorkspaceHistoryCoordinatorLike;
  onRegisterActiveEditor?: (
    documentId: string | undefined,
    editor: Editor
  ) => (() => void) | void;
  placeholderEditorId?: string;
  sync?: WorkspaceSyncApiLike;
}>): null {
  const ctxEditor = useOptionalEditor();
  const editor = explicitEditor ?? ctxEditor;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  const effectsRef = useRef(effects);
  const getCoordinatorRef = useRef(getCoordinator);

  useIsomorphicLayoutEffect(() => {
    effectiveReadOnlyRef.current = effectiveReadOnly;
    effectsRef.current = effects;
    getCoordinatorRef.current = getCoordinator;
  }, [effectiveReadOnly, effects, getCoordinator]);

  useEffect(() => {
    if (!editor) return undefined;
    return onRegisterActiveEditor?.(documentId, editor);
  }, [documentId, editor, onRegisterActiveEditor]);

  const effectSignature = effects.map((handler) => handler.key).join('\0');

  useEffect(() => {
    if (!documentId || !editor || effectsRef.current.length === 0) {
      return undefined;
    }
    const unregisters = effectsRef.current.map((handler, index) =>
      handler.register(
        editor,
        () => effectiveReadOnlyRef.current,
        () => effectsRef.current[index]
      )
    );
    return () => {
      for (const unregister of unregisters) unregister();
    };
  }, [documentId, editor, effectSignature]);

  useIsomorphicLayoutEffect(() => {
    if (
      !documentId ||
      !editor ||
      !getCoordinatorRef.current ||
      (placeholderEditorId !== undefined && editor.id === placeholderEditorId)
    ) {
      return undefined;
    }
    return attachSyncedEditorHistory({
      coordinator: getCoordinatorRef.current(),
      documentId,
      editor,
      sync,
    });
  }, [documentId, editor, placeholderEditorId, sync]);

  return null;
}

export function WorkspaceRoomEventsBridge({
  documentId,
  editor,
  isPendingDocument = RETURN_FALSE,
  onRevoked,
  stopped = false,
  subscribe,
  subscribePending = emptySubscribe,
}: Readonly<{
  documentId: string;
  editor: Editor;
  isPendingDocument?: () => boolean;
  onRevoked: () => void;
  stopped?: boolean;
  subscribe: (
    params: Readonly<{
      documentId: string;
      editor: Editor;
      onRevoked: () => void;
    }>
  ) => (() => void) | void;
  subscribePending?: (listener: () => void) => () => void;
}>): null {
  const onRevokedRef = useRef(onRevoked);
  const isPending = useSyncExternalStore(
    subscribePending,
    isPendingDocument,
    RETURN_FALSE
  );

  useEffect(() => {
    onRevokedRef.current = onRevoked;
  }, [onRevoked]);

  useEffect(() => {
    if (stopped || isPending || typeof subscribe !== 'function') {
      return undefined;
    }
    return subscribe({
      documentId,
      editor,
      onRevoked: () => onRevokedRef.current(),
    });
  }, [documentId, editor, isPending, stopped, subscribe]);

  return null;
}

function MountedWorkspaceEditorShell<TSnapshot, TResult>({
  attachRoomLifecycle,
  baseReadOnly = false,
  children,
  documentId,
  editor,
  history,
  localSave,
  onBaselineSync,
  onEvictSyncToken,
  onRegisterEditor,
  onScopedDocumentEffect,
  renderUnknownElement,
  renderWrapper,
  roomEvents,
  setAuthoredIntent,
  status,
  sync,
  syncEnabled = false,
  unsavedChecks = EMPTY_UNSAVED_CHECKS,
  useUnsavedNavigationGuard = NOOP_UNSAVED_GUARD,
}: WorkspaceEditorShellProps<TSnapshot, TResult> & {
  readonly editor: Editor;
}): ReactElement {
  const localSaver = useWorkspaceLocalSave<TSnapshot, TResult>({
    debounceMs: localSave?.debounceMs,
    documentId,
    editor,
    enabled: Boolean(localSave?.enabled),
    onAfterSave: localSave?.onAfterSave,
    onError: localSave?.onError,
    readSnapshot: localSave?.readSnapshot ?? RETURN_NULL,
    registerSaveHandle: localSave?.registerSaveHandle,
    registerSettle: localSave?.registerSettle,
    save: localSave?.save ?? NOOP_SAVE,
  });

  const session = useWorkspaceSyncSession({
    attachRoomLifecycle,
    baseReadOnly,
    documentId,
    editor,
    onEvictSyncToken,
    onLocalValueChange: localSave?.enabled ? localSaver.schedule : undefined,
    onRegisterEditor,
    onScopedDocumentEffect,
    status,
    sync,
    syncEnabled,
  });

  useInsertionEffect(() => {
    onBaselineSync?.(editor);
  }, [editor, onBaselineSync]);

  useUnsavedNavigationGuard(() => {
    if (syncEnabled && sync?.status && sync.status().unsent > 0) {
      return true;
    }
    return unsavedChecks.some((check) => check());
  });

  const editorRoot = React.createElement(
    EditorRoot,
    {
      editor,
      onValueChange: session.onValueChange,
      readOnly: session.effectiveReadOnly,
      ...(renderUnknownElement ? { renderUnknownElement } : {}),
    },
    history
      ? React.createElement(WorkspaceHistoryBridge, {
          documentId,
          effectiveReadOnly: session.effectiveReadOnly,
          effects: history.effects,
          getCoordinator: history.getCoordinator,
          onRegisterActiveEditor: history.onRegisterActiveEditor,
          placeholderEditorId:
            history.placeholderEditorId ?? WORKSPACE_LOADING_EDITOR_ID,
          sync,
        })
      : null,
    setAuthoredIntent
      ? React.createElement(WorkspaceAuthoredAccessSync, {
          access: status?.access,
          setIntent: setAuthoredIntent,
          syncEnabled,
        })
      : null,
    children
  );

  return React.createElement(
    React.Fragment,
    null,
    documentId && syncEnabled && roomEvents
      ? React.createElement(WorkspaceRoomEventsBridge, {
          documentId,
          editor,
          isPendingDocument: roomEvents.isPendingDocument,
          onRevoked: session.markRevoked,
          stopped: session.sseStopped,
          subscribe: roomEvents.subscribe,
          subscribePending: roomEvents.subscribePending,
        })
      : null,
    renderWrapper
      ? renderWrapper({ children: editorRoot, session })
      : editorRoot
  );
}

export function WorkspaceEditorShell<TSnapshot = unknown, TResult = unknown>(
  props: WorkspaceEditorShellProps<TSnapshot, TResult>
): ReactElement {
  if (props.editor) {
    return React.createElement(
      MountedWorkspaceEditorShell<TSnapshot, TResult>,
      props as WorkspaceEditorShellProps<TSnapshot, TResult> & {
        readonly editor: Editor;
      }
    );
  }
  const { children, className, ...rest } = props;
  return React.createElement(
    'div',
    { ...rest, className, 'data-workspace-editor-shell': 'true' },
    children
  );
}

/** Options customizing excerpt headers, footers, and cursors for a multibuffer. */
export interface MultiBufferDecorationOptions {
  readonly cursorAttributes?: Readonly<Record<string, unknown>>;
  readonly id?: string;
  readonly renderCursor?: (range: Range, index: number) => ReactNode;
  readonly renderExcerptFooter?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly renderExcerptHeader?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly selectionAttributes?: Readonly<Record<string, unknown>>;
}

/** Widget decoration entry anchored to a composite block inside a multibuffer. */
export interface MultiBufferDecorationItem {
  readonly at: readonly [number];
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly block: true;
  readonly blockIndex: number;
  readonly excerpt: MultiBufferExcerpt;
  readonly key: string;
  readonly kind: 'widget';
  readonly render: () => ReactNode;
  readonly rendered?: ReactNode;
  readonly side: -1 | 1;
  readonly slot: 'footer' | 'header';
}

/** Creates a decoration source rendering excerpt headers and footers for a multibuffer. */
export function createMultiBufferDecorationSource<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  options: MultiBufferDecorationOptions = {}
) {
  const buildDecorations = (ctx?: {
    readonly entry?: readonly [unknown, readonly number[]];
  }): readonly MultiBufferDecorationItem[] => {
    const entryPath = ctx?.entry?.[1];
    if (entryPath && entryPath.length !== 1) {
      return [];
    }
    const filterBlockIndex = entryPath ? entryPath[0] : undefined;
    const excerpts = multiBuffer.excerpts();
    const out: MultiBufferDecorationItem[] = [];
    for (const excerpt of excerpts) {
      const { renderExcerptHeader } = options;
      if (renderExcerptHeader) {
        const blockIndex = excerpt.startBlockIndex;
        if (filterBlockIndex === undefined || filterBlockIndex === blockIndex) {
          const rendered = renderExcerptHeader(excerpt);
          out.push({
            at: [blockIndex],
            attributes: {
              'data-multibuffer-excerpt': excerpt.id,
              'data-multibuffer-slot': 'header',
              ...options.selectionAttributes,
            },
            block: true,
            blockIndex,
            excerpt,
            key: `mb-${excerpt.id}-header-${blockIndex}`,
            kind: 'widget',
            render: () => renderExcerptHeader(excerpt),
            rendered,
            side: -1,
            slot: 'header',
          });
        }
      }
      const { renderExcerptFooter } = options;
      if (renderExcerptFooter) {
        const blockIndex = Math.max(
          excerpt.startBlockIndex,
          excerpt.endBlockIndex - 1
        );
        if (filterBlockIndex === undefined || filterBlockIndex === blockIndex) {
          const rendered = renderExcerptFooter(excerpt);
          out.push({
            at: [blockIndex],
            attributes: {
              'data-multibuffer-excerpt': excerpt.id,
              'data-multibuffer-slot': 'footer',
              ...options.selectionAttributes,
            },
            block: true,
            blockIndex,
            excerpt,
            key: `mb-${excerpt.id}-footer-${blockIndex}`,
            kind: 'widget',
            render: () => renderExcerptFooter(excerpt),
            rendered,
            side: 1,
            slot: 'footer',
          });
        }
      }
    }
    return out;
  };

  return Object.freeze({
    getDecorations: () => buildDecorations(),
    id: options.id ?? 'workspace-multibuffer',
    observe: ({ refresh }: { readonly refresh: (arg?: unknown) => void }) =>
      multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: buildDecorations,
  });
}

/** Resolved node-ID or path anchor target inside a composite multibuffer. */
export type MultiBufferAnchorTarget =
  | Readonly<{ id: string; kind: 'node-id' }>
  | Readonly<{ kind: 'node-path'; path: readonly number[] }>;

/** Resolves an excerpt block reference to an anchor target in the composite buffer. */
export function resolveMultiBufferAnchorTarget<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string,
  target?: Readonly<{ blockId?: string; localBlockIndex?: number }>
): MultiBufferAnchorTarget | null {
  const compositeBlockIndex = multiBuffer.toCompositeBlockIndex(
    excerptId,
    target?.blockId ?? target?.localBlockIndex ?? 0
  );
  if (compositeBlockIndex === null) return null;
  const loc = multiBuffer.locateBlock(compositeBlockIndex);
  if (!loc) return null;
  return loc.compositeBlockId.length > 0
    ? { id: loc.compositeBlockId, kind: 'node-id' as const }
    : { kind: 'node-path' as const, path: [compositeBlockIndex] };
}

/** Subscribes to snapshots of a composite MultiBuffer instance. */
export function useMultiBuffer<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>
): MultiBufferSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => multiBuffer.subscribe(onChange),
    [multiBuffer]
  );
  const getSnapshot = useCallback(() => multiBuffer.snapshot(), [multiBuffer]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type MultiBufferAnchorGeometryValue = Readonly<{
  height: number;
  left: number;
  target: MultiBufferAnchorTarget;
  top: number;
  width: number;
}>;

function findMultiBufferAnchorElement(
  rootEl: HTMLElement,
  anchorTarget: MultiBufferAnchorTarget
): HTMLElement | null {
  const wantAttr =
    anchorTarget.kind === 'node-id' ? 'data-block-id' : 'data-editor-path';
  const wantVal =
    anchorTarget.kind === 'node-id'
      ? anchorTarget.id
      : anchorTarget.path.join(',');
  const stack: Element[] = [rootEl];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.getAttribute?.(wantAttr) === wantVal) {
      return cur as HTMLElement;
    }
    const { children } = cur;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  return null;
}

function createMultiBufferAnchorGeometryStore<TCompositeEditor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  target: MultiBufferAnchorTarget | null,
  containerRef: { readonly current: HTMLElement | null } | undefined,
  editableRef: { readonly current: HTMLElement | null } | undefined,
  epsilon: number
) {
  let current: MultiBufferAnchorGeometryValue | null = null;
  const listeners = new Set<() => void>();
  const measure = () => {
    let next: MultiBufferAnchorGeometryValue | null = null;
    if (target) {
      const rootEl = editableRef?.current ?? containerRef?.current ?? null;
      const nodeEl = rootEl
        ? findMultiBufferAnchorElement(rootEl, target)
        : null;
      if (nodeEl && typeof nodeEl.getBoundingClientRect === 'function') {
        const rect = nodeEl.getBoundingClientRect();
        const containerRect = containerRef?.current?.getBoundingClientRect();
        next = {
          height: rect.height,
          left: containerRect ? rect.left - containerRect.left : rect.left,
          target,
          top: containerRect ? rect.top - containerRect.top : rect.top,
          width: rect.width,
        };
      }
    }
    const same =
      current === next ||
      (current !== null &&
        next !== null &&
        current.target === next.target &&
        Math.abs(current.top - next.top) <= epsilon &&
        Math.abs(current.left - next.left) <= epsilon &&
        Math.abs(current.width - next.width) <= epsilon &&
        Math.abs(current.height - next.height) <= epsilon);
    if (!same) {
      current = next;
      for (const l of listeners) l();
    }
  };
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      const unsub = multiBuffer.subscribe(measure);
      queueMicrotask(measure);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    },
  };
}

/** Subscribes to layout-stable anchor geometry for an excerpt inside a composite MultiBuffer. */
export function useMultiBufferAnchorGeometry<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string | null | undefined,
  options?: Readonly<{
    blockId?: string;
    containerRef?: { readonly current: HTMLElement | null };
    editableRef?: { readonly current: HTMLElement | null };
    epsilon?: number;
    localBlockIndex?: number;
  }>
): MultiBufferAnchorGeometryValue | null {
  const snapshot = useMultiBuffer(multiBuffer);
  const blockId = options?.blockId;
  const localBlockIndex = options?.localBlockIndex;
  const target = useMemo(() => {
    void snapshot.revision;
    if (!excerptId) return null;
    return resolveMultiBufferAnchorTarget(multiBuffer, excerptId, {
      ...(blockId !== undefined ? { blockId } : {}),
      ...(localBlockIndex !== undefined ? { localBlockIndex } : {}),
    });
  }, [blockId, excerptId, localBlockIndex, multiBuffer, snapshot.revision]);

  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon ?? 0.5;

  const geometryStore = useMemo(
    () =>
      createMultiBufferAnchorGeometryStore(
        multiBuffer,
        target,
        containerRef,
        editableRef,
        epsilon
      ),
    [containerRef, editableRef, epsilon, multiBuffer, target]
  );

  return useSyncExternalStore(
    geometryStore.subscribe,
    geometryStore.getSnapshot,
    geometryStore.getSnapshot
  );
}

type WorkspaceQueryStoreLike<TData> = Readonly<{
  aggregateRecords?: (spec: any) => Promise<TData>;
  queryDocs?: (spec: any) => Promise<TData>;
  queryRecords?: (spec: any) => Promise<TData>;
  searchDocs?: (spec: any) => Promise<TData>;
  subscribeChanges?: (listener: () => void) => () => void;
}>;

type WorkspaceQueryHookSnapshot<TData> = Readonly<{
  data: TData | undefined;
  error: unknown;
  status: 'error' | 'idle' | 'loading' | 'ready';
}>;

function createWorkspaceQuerySubscription<TData>(
  store: WorkspaceQueryStoreLike<TData> | null | undefined,
  specKey: string | null
) {
  const idleSnap: WorkspaceQueryHookSnapshot<TData> = Object.freeze({
    data: undefined,
    error: undefined,
    status: 'idle' as const,
  });
  if (!store || !specKey) {
    return {
      getSnapshot: () => idleSnap,
      subscribe: () => () => {},
    };
  }
  const parsedSpec = JSON.parse(specKey) as Readonly<{
    readonly kind?: string;
    readonly [key: string]: unknown;
  }>;
  let current: WorkspaceQueryHookSnapshot<TData> = Object.freeze({
    data: undefined,
    error: undefined,
    status: 'loading' as const,
  });
  const listeners = new Set<() => void>();
  const emit = (next: WorkspaceQueryHookSnapshot<TData>) => {
    current = next;
    for (const l of listeners) l();
  };
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      let cancelled = false;
      const run = async () => {
        try {
          let data: TData | undefined;
          switch (parsedSpec.kind) {
            case 'aggregate': {
              data = await store.aggregateRecords?.(parsedSpec);
              break;
            }
            case 'records': {
              data = await store.queryRecords?.(parsedSpec);
              break;
            }
            case 'search': {
              data = await store.searchDocs?.(parsedSpec);
              break;
            }
            default: {
              data = await store.queryDocs?.(parsedSpec);
              break;
            }
          }
          if (!cancelled) {
            emit(
              Object.freeze({
                data,
                error: undefined,
                status: 'ready' as const,
              })
            );
          }
        } catch (error) {
          if (!cancelled) {
            emit(
              Object.freeze({
                data: undefined,
                error,
                status: 'error' as const,
              })
            );
          }
        }
      };
      void run();
      const unsub = store.subscribeChanges?.(() => {
        void run();
      });
      return () => {
        cancelled = true;
        listeners.delete(listener);
        unsub?.();
      };
    },
  };
}

/** Subscribes a React component to reactive queries against a `WorkspaceQueryStore`. */
export function useWorkspaceQuery(
  store: WorkspaceQueryStoreLike<unknown> | null | undefined,
  spec:
    | Readonly<{ readonly kind?: string; readonly [key: string]: unknown }>
    | null
    | undefined
): WorkspaceQueryHookSnapshot<unknown> {
  const specKey = useMemo(
    () => (store != null && spec != null ? JSON.stringify(spec) : null),
    [spec, store]
  );

  const querySub = useMemo(
    () => createWorkspaceQuerySubscription(store, specKey),
    [specKey, store]
  );

  return useSyncExternalStore(
    querySub.subscribe,
    querySub.getSnapshot,
    querySub.getSnapshot
  );
}

/** Subscribes to snapshots of a workspace transclusion controller. */
export function useWorkspaceTransclusion(
  controller: WorkspaceTransclusionController
): WorkspaceTransclusionSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => controller.subscribe(onChange),
    [controller]
  );
  const getSnapshot = useCallback(() => controller.snapshot(), [controller]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useWorkspaceTransclusionHost(): WorkspaceTransclusionHost | null {
  return useContext(WorkspaceTransclusionHostContext);
}

export function useDocumentTitleBurst(
  onFlush?: (title: string) => void,
  delayMs = 250
) {
  const pendingRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFlushRef = useRef(onFlush);
  useEffect(() => {
    onFlushRef.current = onFlush;
  }, [onFlush]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pendingRef.current !== null) {
      const next = pendingRef.current;
      pendingRef.current = null;
      onFlushRef.current?.(next);
    }
  }, []);

  const push = useCallback(
    (title: string) => {
      pendingRef.current = title;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flush();
      }, delayMs);
    },
    [delayMs, flush]
  );

  useEffect(() => () => flush(), [flush]);

  return useMemo(() => ({ flush, push }), [flush, push]);
}

export function useWorkspaceActiveRowReveal(activeId?: string | null) {
  const rowRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (
      activeId &&
      rowRef.current &&
      typeof rowRef.current.scrollIntoView === 'function'
    ) {
      rowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [activeId]);
  return rowRef;
}

export function useWorkspaceCollapsibleList(initialOpen = true) {
  const [open, setOpen] = useState(initialOpen);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  return { open, setOpen, toggle };
}

export function useWorkspaceDefaultTemplate(
  initialTemplateId: string | null = null
) {
  const [templateId, setTemplateId] = useState<string | null>(
    initialTemplateId
  );
  return { setTemplateId, templateId };
}

export function useWorkspaceExport() {
  const [exporting, setExporting] = useState(false);
  const runExport = useCallback(
    async <T>(task: () => Promise<T>): Promise<T> => {
      setExporting(true);
      try {
        return await task();
      } finally {
        setExporting(false);
      }
    },
    []
  );
  return { exporting, runExport, setExporting };
}

const EMPTY_DOCUMENTS: readonly DocSummary[] = Object.freeze([]);

export function useWorkspaceHomeHub() {
  const ws = useContext(WorkspaceContext);
  const subscribe = useCallback(
    (onChange: () => void) =>
      ws ? ws.subscribe(onChange) : emptySubscribe(onChange),
    [ws]
  );
  const getRevision = useCallback(() => (ws ? ws.revision() : 0), [ws]);
  const revision = useSyncExternalStore(subscribe, getRevision, getRevision);
  const documents = useMemo(
    () => (ws ? ws.listDocuments() : EMPTY_DOCUMENTS),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision invalidates workspace doc list
    [ws, revision]
  );
  return { documents };
}

export function useWorkspaceHoverPeek() {
  const [docId, setDocId] = useState<string | null>(null);
  const clear = useCallback(() => setDocId(null), []);
  return { clear, docId, setDocId };
}

export function useWorkspaceInbox() {
  const ws = useContext(WorkspaceContext);
  const [items, setItems] = useState<readonly unknown[]>([]);
  const subscribe = useCallback(
    (onChange: () => void) =>
      ws ? ws.subscribe(onChange) : emptySubscribe(onChange),
    [ws]
  );
  const getRevision = useCallback(() => (ws ? ws.revision() : 0), [ws]);
  useSyncExternalStore(subscribe, getRevision, getRevision);
  return { items, setItems };
}

export function useWorkspacePanelResizeHandle(
  options?: Readonly<{
    initialWidth?: number;
    maxWidth?: number;
    minWidth?: number;
    onResize?: (width: number) => void;
  }>
) {
  const minWidth = options?.minWidth ?? 160;
  const maxWidth = options?.maxWidth ?? 600;
  const [width, setWidth] = useState(options?.initialWidth ?? 260);
  const [resizing, setResizing] = useState(false);
  const onResizeRef = useRef(options?.onResize);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    onResizeRef.current = options?.onResize;
  }, [options?.onResize]);
  useEffect(
    () => () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    },
    []
  );

  const onPointerDown = useCallback(
    (event?: ReactPointerEvent<HTMLElement>) => {
      if (!event || typeof window === 'undefined') return;
      cleanupDragRef.current?.();
      const startX = event.clientX;
      const startWidth = width;
      setResizing(true);

      const onMove = (moveEvent: PointerEvent) => {
        const next = Math.max(
          minWidth,
          Math.min(maxWidth, startWidth + (moveEvent.clientX - startX))
        );
        setWidth(next);
        onResizeRef.current?.(next);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (cleanupDragRef.current === cleanup) {
          cleanupDragRef.current = null;
        }
      };
      const onUp = () => {
        setResizing(false);
        cleanup();
      };
      cleanupDragRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [maxWidth, minWidth, width]
  );

  return { onPointerDown, resizing, width };
}

export function useWorkspacePreviewGuard(initialGuarded = false) {
  const [guarded, setGuarded] = useState(initialGuarded);
  return { guarded, setGuarded };
}

export function useWorkspaceRemoteHydration(): Readonly<{ hydrated: boolean }>;
export function useWorkspaceRemoteHydration<TData>(
  data: TData | undefined,
  hydrate: (data: TData) => void
): void;
export function useWorkspaceRemoteHydration<TData>(
  data?: TData,
  hydrate?: (data: TData) => void
): Readonly<{ hydrated: boolean }> | void {
  const ws = useContext(WorkspaceContext);
  const subscribe = useCallback(
    (onChange: () => void) =>
      ws ? ws.subscribe(onChange) : emptySubscribe(onChange),
    [ws]
  );
  const getRevision = useCallback(() => (ws ? ws.revision() : 0), [ws]);
  const revision = useSyncExternalStore(subscribe, getRevision, getRevision);

  const hydratedRef = useRef(Boolean(data));
  const hydrateRef = useRef(hydrate);

  useEffect(() => {
    hydrateRef.current = hydrate;
  }, [hydrate]);

  useEffect(() => {
    if (!hydrateRef.current || hydratedRef.current || !data) return;
    hydratedRef.current = true;
    hydrateRef.current(data);
  }, [data]);

  if (typeof hydrate === 'function') return undefined;
  return { hydrated: ws === null || revision >= 0 };
}

export function useWorkspaceSheetEscape(onClose?: () => void) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);
}

export function useWorkspaceSidebarRow(
  docId?: string | null,
  activeDocId?: string | null
) {
  return useMemo(
    () => ({ active: Boolean(docId && activeDocId && docId === activeDocId) }),
    [activeDocId, docId]
  );
}

export function useWorkspaceSortableListDnd() {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  return { draggingId, setDraggingId };
}

export function useWorkspaceTemplateGallery(
  initialTemplates: readonly unknown[] = []
) {
  const [templates, setTemplates] =
    useState<readonly unknown[]>(initialTemplates);
  return { setTemplates, templates };
}

export function useWorkspaceTreeDnd() {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  return { draggingId, setDraggingId };
}
