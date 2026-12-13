import type { Editor, HistoryReplayOptions, RootKey } from '../core';

/** Outcome returned by a coordinated external undo or redo callback. */
export type WorkspaceHistoryActionResult =
  | 'applied'
  | 'blocked'
  | 'skipped'
  | boolean
  | void;

/** External undoable action interleaved with attached editors on one timeline. */
export type WorkspaceHistoryAction = Readonly<{
  id?: string;
  label?: string;
  mergeKey?: string;
  mergeWindowMs?: number;
  redo: () =>
    | WorkspaceHistoryActionResult
    | Promise<WorkspaceHistoryActionResult>;
  scopeKey?: string;
  undo: () =>
    | WorkspaceHistoryActionResult
    | Promise<WorkspaceHistoryActionResult>;
}>;

/** Read-only summary of one entry on a history coordinator stack. */
export type WorkspaceHistoryEntry = Readonly<{
  id: string;
  key?: string;
  kind: 'action' | 'editor';
  label?: string;
  timestamp: number;
}>;

/** Notification emitted after a coordinated undo or redo step settles. */
export type WorkspaceHistoryStepEvent = Readonly<{
  direction: 'redo' | 'undo';
  entry: WorkspaceHistoryEntry;
  status: 'applied' | 'blocked' | 'failed' | 'revealed' | 'skipped';
}>;

/** Context passed to `ensureMounted` before replaying a retained editor or hidden root. */
export type WorkspaceHistoryEnsureMountedInfo = Readonly<{
  direction: 'redo' | 'undo';
  entry: WorkspaceHistoryEntry;
  root?: RootKey;
}>;

/** Outcome returned by `ensureMounted` or a registered reveal handler. */
export type WorkspaceHistoryEnsureMountedResult = boolean | 'revealed';

/** Options for attaching an editor to a history coordinator. */
export type WorkspaceHistoryAttachOptions = Readonly<{
  label?: string;
  preserve?: boolean;
}>;

/** Options for replaying one coordinated undo or redo step. */
export type WorkspaceHistoryReplayOptions = HistoryReplayOptions &
  Readonly<{ editorId?: string }>;

/** Configuration options accepted by `createHistoryCoordinator` from `platejs/history`. */
export type WorkspaceHistoryBaseCoordinatorOptions = Readonly<{
  ensureMounted?: (
    key: string,
    info: WorkspaceHistoryEnsureMountedInfo
  ) =>
    | WorkspaceHistoryEnsureMountedResult
    | Promise<WorkspaceHistoryEnsureMountedResult>;
  id?: string;
  maxDepth?: number;
  maxRetainedBytes?: number;
  maxRetainedEditors?: number;
  onStep?: (event: WorkspaceHistoryStepEvent) => void;
}>;

/** Settled result returned by coordinated undo/redo operations. */
export type WorkspaceHistoryResult = Readonly<{
  entry?: WorkspaceHistoryEntry;
  status:
    | 'applied'
    | 'blocked'
    | 'busy'
    | 'empty'
    | 'failed'
    | 'revealed'
    | 'skipped';
}>;

/** Structural interface matching `HistoryCoordinator` from `platejs/history`. */
export interface WorkspaceHistoryCoordinator {
  readonly attach: (
    key: string,
    editor: Editor,
    options?: WorkspaceHistoryAttachOptions
  ) => () => void;
  readonly canRedo: (options?: WorkspaceHistoryReplayOptions) => boolean;
  readonly canUndo: (options?: WorkspaceHistoryReplayOptions) => boolean;
  readonly clear: (key?: string) => void;
  readonly destroy: () => void;
  readonly entries: (
    branch?: 'redo' | 'undo'
  ) => readonly WorkspaceHistoryEntry[];
  readonly getActiveKey: () => string | null;
  readonly getRetainedKeys: () => readonly string[];
  readonly id?: string;
  readonly matchesEditorId: (editorId: string) => boolean;
  readonly record: (action: WorkspaceHistoryAction) => string;
  readonly redo: (
    options?: WorkspaceHistoryReplayOptions
  ) => Promise<WorkspaceHistoryResult>;
  readonly remove: (id: string) => boolean;
  readonly setActive: (key: string | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: (
    options?: WorkspaceHistoryReplayOptions
  ) => Promise<WorkspaceHistoryResult>;
  readonly undoAction: (id: string) => Promise<WorkspaceHistoryResult>;
}

/** Minimal history-coordinator read surface needed to await editor attachment. */
export type WorkspaceHistoryAttachmentTarget = Pick<
  WorkspaceHistoryCoordinator,
  'getActiveKey' | 'getRetainedKeys' | 'matchesEditorId' | 'subscribe'
>;

/** Callback invoked when cross-page undo/redo needs a document mounted or revealed. */
export type WorkspaceHistoryRevealHandler = (
  key: string,
  info: WorkspaceHistoryEnsureMountedInfo
) =>
  | WorkspaceHistoryEnsureMountedResult
  | Promise<WorkspaceHistoryEnsureMountedResult>;

/** Workspace history action accepting an explicit nullable `scopeKey`. */
export type ScopedWorkspaceHistoryAction = Omit<
  WorkspaceHistoryAction,
  'scopeKey'
> &
  Readonly<{
    scopeKey: string | null;
  }>;

/** Factory signature matching `createHistoryCoordinator` from `platejs/history`. */
export type WorkspaceHistoryCoordinatorFactory = (
  options: WorkspaceHistoryBaseCoordinatorOptions
) => WorkspaceHistoryCoordinator;

/**
 * Waits until a retained document key attaches to the history coordinator,
 * resolving `false` if evicted, aborted, or timed out.
 */
export const waitForHistoryCoordinatorAttachment = (
  coordinator: WorkspaceHistoryAttachmentTarget,
  key: string,
  options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>
): Promise<boolean> => {
  const isAttached = () =>
    coordinator.getActiveKey() === key || coordinator.matchesEditorId(key);

  if (isAttached()) return Promise.resolve(true);
  if (!coordinator.getRetainedKeys().includes(key)) {
    return Promise.resolve(false);
  }
  if (options?.signal?.aborted) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | null = null;

    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
      unsubscribe?.();
      unsubscribe = null;
      resolve(value);
    };

    const onAbort = () => finish(false);

    const check = () => {
      if (isAttached()) {
        finish(true);
      } else if (!coordinator.getRetainedKeys().includes(key)) {
        finish(false);
      }
    };

    unsubscribe = coordinator.subscribe(check);
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(false), options?.timeoutMs ?? 8000);
    check();
  });
};

/**
 * Creates a cross-page reveal handler for `ensureMounted`: if the target
 * document is already open, waits for deferred editor attachment; otherwise
 * navigates to it and settles as `'revealed'`.
 */
export const createWorkspaceCrossPageRevealHandler =
  ({
    coordinator,
    currentDocumentId,
    navigateToDocument,
    signal,
    timeoutMs,
  }: Readonly<{
    coordinator: WorkspaceHistoryAttachmentTarget;
    currentDocumentId: string | undefined;
    navigateToDocument: (documentId: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }>): WorkspaceHistoryRevealHandler =>
  (key) => {
    if (currentDocumentId === key) {
      return waitForHistoryCoordinatorAttachment(coordinator, key, {
        ...(signal ? { signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
    }

    navigateToDocument(key);

    return 'revealed';
  };

/** Options configuring `createWorkspaceHistoryCoordinator`. */
export type WorkspaceHistoryCoordinatorOptions = Readonly<{
  /** Optional eager coordinator factory; hydrates immediately when provided. */
  createCoordinator?: WorkspaceHistoryCoordinatorFactory;
  /** Optional custom `ensureMounted` router receiving the active reveal handler. */
  ensureMounted?: (
    key: string,
    info: WorkspaceHistoryEnsureMountedInfo,
    registeredHandler: WorkspaceHistoryRevealHandler | null
  ) =>
    | WorkspaceHistoryEnsureMountedResult
    | Promise<WorkspaceHistoryEnsureMountedResult>;
  id: string;
  /** Lazy factory loader used when hydrating on demand (keeps `platejs/history` out of eager app-shell bundles). */
  loadCreateCoordinator?: () => Promise<WorkspaceHistoryCoordinatorFactory>;
  maxDepth?: number;
  maxRetainedEditors?: number;
  /** Invoked when a labeled `'action'` entry applies during undo/redo. */
  onActionStep?: (
    event: Readonly<{
      direction: 'redo' | 'undo';
      entry: WorkspaceHistoryEntry;
      label: string;
    }>
  ) => void;
  onStep?: (event: WorkspaceHistoryStepEvent) => void;
  pendingIdPrefix?: string;
  unhydratedAttachErrorMessage?: string;
}>;

/** Controller returned by `createWorkspaceHistoryCoordinator`. */
export type WorkspaceHistoryCoordinatorController = Readonly<{
  coordinator: WorkspaceHistoryCoordinator;
  hydrate: (
    createCoordinator: WorkspaceHistoryCoordinatorFactory
  ) => WorkspaceHistoryCoordinator;
  load: () => Promise<WorkspaceHistoryCoordinator>;
  recordAction: (action: ScopedWorkspaceHistoryAction) => string;
  registerRevealHandler: (handler: WorkspaceHistoryRevealHandler) => () => void;
  syncUser: (userId: string | null | undefined) => void;
}>;

type PendingRecordOp = {
  action: WorkspaceHistoryAction;
  pendingId: string;
  timestamp: number;
};

const hasReplayFilter = (options?: WorkspaceHistoryReplayOptions) =>
  Boolean(options?.authors || options?.origins || options?.ignoredOrigins);

/**
 * Creates a workspace-level `HistoryCoordinator` wrapper supporting lazy or
 * eager hydration, pre-load action queuing, generation-safe teardown, user
 * change clearing, and cross-page reveal registration without eagerly importing
 * `platejs/history`.
 */
export const createWorkspaceHistoryCoordinator = ({
  createCoordinator: eagerCreateCoordinator,
  ensureMounted,
  id,
  loadCreateCoordinator,
  maxDepth = 100,
  maxRetainedEditors = 24,
  onActionStep,
  onStep,
  pendingIdPrefix = `pending-${id}-history`,
  unhydratedAttachErrorMessage,
}: WorkspaceHistoryCoordinatorOptions): WorkspaceHistoryCoordinatorController => {
  let realCoordinator: WorkspaceHistoryCoordinator | null = null;
  let coordinatorPromise: Promise<WorkspaceHistoryCoordinator> | null = null;
  let unsubscribeReal: (() => void) | null = null;
  let revealHandler: WorkspaceHistoryRevealHandler | null = null;
  let boundUserId: string | null | undefined;
  let generation = 0;
  let pendingActiveKey: string | null | undefined;
  let pendingSeq = 0;

  const pendingRecords: PendingRecordOp[] = [];
  const pendingIdToRealId = new Map<string, string>();
  const subscribers = new Set<() => void>();

  const notifySubscribers = () => {
    for (const listener of subscribers) {
      listener();
    }
  };

  const buildCoordinatorOptions =
    (): WorkspaceHistoryBaseCoordinatorOptions => ({
      ensureMounted: (key, info) =>
        ensureMounted
          ? ensureMounted(key, info, revealHandler)
          : (revealHandler?.(key, info) ?? false),
      id,
      maxDepth,
      maxRetainedEditors,
      onStep: (event) => {
        onStep?.(event);
        if (
          onActionStep &&
          event.status === 'applied' &&
          event.entry.kind === 'action' &&
          event.entry.label
        ) {
          onActionStep({
            direction: event.direction,
            entry: event.entry,
            label: event.entry.label,
          });
        }
      },
    });

  const hydrate = (
    factory: WorkspaceHistoryCoordinatorFactory
  ): WorkspaceHistoryCoordinator => {
    if (realCoordinator) return realCoordinator;

    const instance = factory(buildCoordinatorOptions());

    for (const item of pendingRecords.splice(0)) {
      const realId = instance.record(item.action);
      pendingIdToRealId.set(item.pendingId, realId);
    }

    if (pendingActiveKey !== undefined) {
      instance.setActive(pendingActiveKey);
      pendingActiveKey = undefined;
    }

    realCoordinator = instance;
    coordinatorPromise = Promise.resolve(instance);
    unsubscribeReal = instance.subscribe(notifySubscribers);
    notifySubscribers();

    return instance;
  };

  const load = (): Promise<WorkspaceHistoryCoordinator> => {
    if (realCoordinator) return Promise.resolve(realCoordinator);
    if (coordinatorPromise) return coordinatorPromise;

    if (!loadCreateCoordinator) {
      return Promise.reject(
        new Error(
          unhydratedAttachErrorMessage ??
            `Workspace history coordinator "${id}" has no loadCreateCoordinator configured.`
        )
      );
    }

    const loadGen = generation;
    const pending = loadCreateCoordinator().then(
      (factory) => {
        if (loadGen !== generation) {
          const discarded = factory(buildCoordinatorOptions());
          discarded.destroy();
          return discarded;
        }

        return hydrate(factory);
      },
      (error: unknown) => {
        if (coordinatorPromise === pending) {
          coordinatorPromise = null;
        }
        throw error;
      }
    );

    coordinatorPromise = pending;

    return pending;
  };

  const coordinator: WorkspaceHistoryCoordinator = {
    attach: (
      key: string,
      editor: Editor,
      options?: WorkspaceHistoryAttachOptions
    ) => {
      if (!realCoordinator) {
        throw new Error(
          unhydratedAttachErrorMessage ??
            `Workspace history coordinator "${id}" must be hydrated before calling attach().`
        );
      }

      return realCoordinator.attach(key, editor, options);
    },
    canRedo: (options?: WorkspaceHistoryReplayOptions) =>
      realCoordinator ? realCoordinator.canRedo(options) : false,
    canUndo: (options?: WorkspaceHistoryReplayOptions) => {
      if (realCoordinator) return realCoordinator.canUndo(options);
      if (options?.editorId !== undefined || hasReplayFilter(options)) {
        return false;
      }

      return pendingRecords.length > 0;
    },
    clear: (key?: string) => {
      if (realCoordinator) {
        realCoordinator.clear(key);
        return;
      }
      if (key !== undefined) {
        const before = pendingRecords.length;
        for (let i = pendingRecords.length - 1; i >= 0; i -= 1) {
          if (pendingRecords[i]?.action.scopeKey === key) {
            pendingRecords.splice(i, 1);
          }
        }
        if (pendingRecords.length !== before) notifySubscribers();
        return;
      }
      if (pendingRecords.length === 0) return;
      pendingRecords.length = 0;
      notifySubscribers();
    },
    destroy: () => {
      generation += 1;
      pendingRecords.length = 0;
      pendingIdToRealId.clear();
      pendingActiveKey = undefined;
      pendingSeq = 0;
      unsubscribeReal?.();
      unsubscribeReal = null;
      realCoordinator?.destroy();
      realCoordinator = null;
      coordinatorPromise = null;
      notifySubscribers();
    },
    entries: (branch?: 'redo' | 'undo'): readonly WorkspaceHistoryEntry[] => {
      if (realCoordinator) return realCoordinator.entries(branch);
      if (branch === 'redo') return [];

      return pendingRecords.toReversed().map((item) => ({
        id: item.pendingId,
        ...(item.action.scopeKey !== undefined
          ? { key: item.action.scopeKey }
          : {}),
        kind: 'action' as const,
        label: item.action.label,
        timestamp: item.timestamp,
      }));
    },
    getActiveKey: () =>
      realCoordinator
        ? realCoordinator.getActiveKey()
        : (pendingActiveKey ?? null),
    getRetainedKeys: () =>
      realCoordinator ? realCoordinator.getRetainedKeys() : [],
    id,
    matchesEditorId: (editorId: string) =>
      realCoordinator
        ? realCoordinator.matchesEditorId(editorId)
        : editorId === id,
    record: (action: WorkspaceHistoryAction): string => {
      if (realCoordinator) {
        return realCoordinator.record(action);
      }

      pendingSeq += 1;
      const pendingId = action.id ?? `${pendingIdPrefix}-${pendingSeq}`;
      pendingRecords.push({
        action: action.id ? action : { ...action, id: pendingId },
        pendingId,
        timestamp: Date.now(),
      });
      notifySubscribers();
      if (loadCreateCoordinator) {
        void load().catch(() => {});
      }

      return pendingId;
    },
    redo: async (
      options?: WorkspaceHistoryReplayOptions
    ): Promise<WorkspaceHistoryResult> => {
      const instance = await load();

      return instance.redo(options);
    },
    remove: (entryId: string): boolean => {
      if (realCoordinator) {
        const resolvedId = pendingIdToRealId.get(entryId) ?? entryId;
        pendingIdToRealId.delete(entryId);

        return realCoordinator.remove(resolvedId);
      }

      const index = pendingRecords.findIndex(
        (item) => item.pendingId === entryId
      );

      if (index === -1) return false;
      pendingRecords.splice(index, 1);
      notifySubscribers();

      return true;
    },
    setActive: (key: string | null) => {
      if (realCoordinator) {
        realCoordinator.setActive(key);
        return;
      }
      if (pendingActiveKey === key) return;
      pendingActiveKey = key;
      notifySubscribers();
    },
    subscribe: (listener: () => void) => {
      subscribers.add(listener);

      return () => {
        subscribers.delete(listener);
      };
    },
    undo: async (
      options?: WorkspaceHistoryReplayOptions
    ): Promise<WorkspaceHistoryResult> => {
      const instance = await load();

      return instance.undo(options);
    },
    undoAction: async (entryId: string): Promise<WorkspaceHistoryResult> => {
      const instance = await load();
      const resolvedId = pendingIdToRealId.get(entryId) ?? entryId;

      return instance.undoAction(resolvedId);
    },
  };

  if (eagerCreateCoordinator) {
    hydrate(eagerCreateCoordinator);
  }

  return {
    coordinator,
    hydrate,
    load,
    recordAction: (action) => {
      const { scopeKey, ...rest } = action;

      return coordinator.record(
        scopeKey === null ? rest : { ...rest, scopeKey }
      );
    },
    registerRevealHandler: (handler) => {
      revealHandler = handler;

      return () => {
        if (revealHandler === handler) {
          revealHandler = null;
        }
      };
    },
    syncUser: (userId) => {
      const next = userId ?? null;
      if (boundUserId !== undefined && boundUserId !== next) {
        coordinator.clear();
      }
      boundUserId = next;
    },
  };
};
