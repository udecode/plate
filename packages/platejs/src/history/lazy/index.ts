import type {
  HistoryCoordinator,
  HistoryCoordinatorAction,
  HistoryCoordinatorAttachOptions,
  HistoryCoordinatorEnsureMountedInfo,
  HistoryCoordinatorEnsureMountedResult,
  HistoryCoordinatorEntry,
  HistoryCoordinatorOptions,
  HistoryCoordinatorReplayOptions,
  HistoryCoordinatorResult,
} from '../coordinator';

/** Minimal history-coordinator read surface needed to await editor attachment. */
export type HistoryAttachmentTarget = Pick<
  HistoryCoordinator,
  'getActiveKey' | 'getRetainedKeys' | 'matchesEditorId' | 'subscribe'
>;

/** Callback invoked when cross-page undo/redo needs a document mounted or revealed. */
export type HistoryRevealHandler = (
  key: string,
  info: HistoryCoordinatorEnsureMountedInfo
) =>
  | HistoryCoordinatorEnsureMountedResult
  | Promise<HistoryCoordinatorEnsureMountedResult>;

/** History coordinator action accepting an explicit nullable `scopeKey`. */
export type ScopedHistoryAction = Omit<HistoryCoordinatorAction, 'scopeKey'> &
  Readonly<{
    scopeKey: string | null;
  }>;

/** Factory signature matching `createHistoryCoordinator` from `platejs/history`. */
export type HistoryCoordinatorFactory = (
  options: HistoryCoordinatorOptions
) => HistoryCoordinator;

/**
 * Waits until a retained document key attaches to the history coordinator,
 * resolving `false` if evicted, aborted, or timed out.
 */
export const waitForHistoryCoordinatorAttachment = (
  coordinator: HistoryAttachmentTarget,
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
export const createCrossPageRevealHandler =
  ({
    coordinator,
    currentDocumentId,
    navigateToDocument,
    signal,
    timeoutMs,
  }: Readonly<{
    coordinator: HistoryAttachmentTarget;
    currentDocumentId: string | undefined;
    navigateToDocument: (documentId: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }>): HistoryRevealHandler =>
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

/** Options configuring `createLazyHistoryCoordinator`. */
export type LazyHistoryCoordinatorOptions = Readonly<{
  /** Optional eager factory; hydrates immediately when provided. */
  createCoordinator?: HistoryCoordinatorFactory;
  /** Optional custom `ensureMounted` router receiving the active reveal handler. */
  ensureMounted?: (
    key: string,
    info: HistoryCoordinatorEnsureMountedInfo,
    registeredHandler: HistoryRevealHandler | null
  ) =>
    | HistoryCoordinatorEnsureMountedResult
    | Promise<HistoryCoordinatorEnsureMountedResult>;
  id: string;
  /** Lazy factory loader used on demand so `platejs/history` stays out of eager bundles. */
  loadCreateCoordinator?: () => Promise<HistoryCoordinatorFactory>;
  maxDepth?: number;
  maxRetainedBytes?: number;
  maxRetainedEditors?: number;
  /** Invoked when a labeled `'action'` entry applies during undo/redo. */
  onActionStep?: (
    event: Readonly<{
      direction: 'redo' | 'undo';
      entry: HistoryCoordinatorEntry;
      label: string;
    }>
  ) => void;
  onStep?: HistoryCoordinatorOptions['onStep'];
  pendingIdPrefix?: string;
  unhydratedAttachErrorMessage?: string;
}>;

/** Controller returned by `createLazyHistoryCoordinator`. */
export type LazyHistoryCoordinatorController = Readonly<{
  coordinator: HistoryCoordinator;
  hydrate: (createCoordinator: HistoryCoordinatorFactory) => HistoryCoordinator;
  load: () => Promise<HistoryCoordinator>;
  recordAction: (action: ScopedHistoryAction) => string;
  registerRevealHandler: (handler: HistoryRevealHandler) => () => void;
  syncUser: (userId: string | null | undefined) => void;
}>;

type PendingRecordOp = {
  action: HistoryCoordinatorAction;
  pendingId: string;
  timestamp: number;
};

const hasReplayFilter = (options?: HistoryCoordinatorReplayOptions) =>
  Boolean(options?.authors || options?.origins || options?.ignoredOrigins);

/**
 * Creates a zero-runtime-dependency lazy `HistoryCoordinator` proxy supporting
 * synchronous hydration, on-demand loading, pre-load action queuing, user
 * switch clearing, and cross-page reveal registration.
 */
export const createLazyHistoryCoordinator = ({
  createCoordinator: eagerCreateCoordinator,
  ensureMounted,
  id,
  loadCreateCoordinator,
  maxDepth = 100,
  maxRetainedBytes,
  maxRetainedEditors = 24,
  onActionStep,
  onStep,
  pendingIdPrefix = `pending-${id}-history`,
  unhydratedAttachErrorMessage,
}: LazyHistoryCoordinatorOptions): LazyHistoryCoordinatorController => {
  let realCoordinator: HistoryCoordinator | null = null;
  let coordinatorPromise: Promise<HistoryCoordinator> | null = null;
  let unsubscribeReal: (() => void) | null = null;
  let revealHandler: HistoryRevealHandler | null = null;
  let boundUserId: string | null | undefined;
  let generation = 0;
  let pendingActiveKey: string | null | undefined;
  let pendingSeq = 0;

  const pendingRecords: PendingRecordOp[] = [];
  const pendingIdToRealId = new Map<string, string>();
  const subscribers = new Set<() => void>();

  const notifySubscribers = () => {
    for (const listener of subscribers) listener();
  };

  const buildOptions = (): HistoryCoordinatorOptions => ({
    ensureMounted: (key, info) =>
      ensureMounted
        ? ensureMounted(key, info, revealHandler)
        : (revealHandler?.(key, info) ?? false),
    id,
    maxDepth,
    ...(maxRetainedBytes !== undefined ? { maxRetainedBytes } : {}),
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

  const hydrate = (factory: HistoryCoordinatorFactory): HistoryCoordinator => {
    if (realCoordinator) return realCoordinator;

    const instance = factory(buildOptions());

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

  const load = (): Promise<HistoryCoordinator> => {
    if (realCoordinator) return Promise.resolve(realCoordinator);
    if (coordinatorPromise) return coordinatorPromise;
    if (!loadCreateCoordinator) {
      return Promise.reject(
        new Error(
          unhydratedAttachErrorMessage ??
            `History coordinator "${id}" has no loadCreateCoordinator configured.`
        )
      );
    }

    const loadGen = generation;
    const pending = loadCreateCoordinator().then(
      (factory) => {
        if (loadGen !== generation) {
          const discarded = factory(buildOptions());
          discarded.destroy();
          return discarded;
        }

        return hydrate(factory);
      },
      (error: unknown) => {
        if (coordinatorPromise === pending) coordinatorPromise = null;
        throw error;
      }
    );

    coordinatorPromise = pending;

    return pending;
  };

  const coordinator: HistoryCoordinator = {
    attach: (
      key: string,
      editor: Parameters<HistoryCoordinator['attach']>[1],
      options?: HistoryCoordinatorAttachOptions
    ) => {
      if (!realCoordinator) {
        throw new Error(
          unhydratedAttachErrorMessage ??
            `History coordinator "${id}" must be hydrated before calling attach().`
        );
      }

      return realCoordinator.attach(key, editor, options);
    },
    canRedo: (options?: HistoryCoordinatorReplayOptions) =>
      realCoordinator ? realCoordinator.canRedo(options) : false,
    canUndo: (options?: HistoryCoordinatorReplayOptions) => {
      if (realCoordinator) return realCoordinator.canUndo(options);
      if (options?.editorId !== undefined || hasReplayFilter(options)) {
        return false;
      }

      return pendingRecords.length > 0;
    },
    clear: (key?: string) => {
      if (realCoordinator) {
        if (key === undefined) pendingIdToRealId.clear();
        realCoordinator.clear(key);
        return;
      }
      if (key !== undefined) {
        const before = pendingRecords.length;
        for (let i = pendingRecords.length - 1; i >= 0; i -= 1) {
          const item = pendingRecords[i];
          if (item?.action.scopeKey === key) {
            pendingRecords.splice(i, 1);
            pendingIdToRealId.delete(item.pendingId);
          }
        }
        if (pendingRecords.length !== before) notifySubscribers();
        return;
      }
      pendingIdToRealId.clear();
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
      revealHandler = null;
      boundUserId = undefined;
      unsubscribeReal?.();
      unsubscribeReal = null;
      realCoordinator?.destroy();
      realCoordinator = null;
      coordinatorPromise = null;
      notifySubscribers();
      subscribers.clear();
    },
    ensureMounted: (scopeId: string) =>
      realCoordinator?.ensureMounted
        ? realCoordinator.ensureMounted(scopeId)
        : Promise.resolve({ mounted: false, scopeId }),
    entries: (branch?: 'redo' | 'undo'): readonly HistoryCoordinatorEntry[] => {
      if (realCoordinator) return realCoordinator.entries(branch);
      if (branch === 'redo') return [];

      return [...pendingRecords].reverse().map((item) => ({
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
    record: (action: HistoryCoordinatorAction): string => {
      if (realCoordinator) return realCoordinator.record(action);

      pendingSeq += 1;
      const pendingId = action.id ?? `${pendingIdPrefix}-${pendingSeq}`;
      pendingRecords.push({
        action: action.id ? action : { ...action, id: pendingId },
        pendingId,
        timestamp: Date.now(),
      });
      notifySubscribers();
      if (loadCreateCoordinator) void load().catch(() => {});

      return pendingId;
    },
    redo: async (
      options?: HistoryCoordinatorReplayOptions
    ): Promise<HistoryCoordinatorResult> => {
      if (!realCoordinator) return { status: 'empty' };

      return realCoordinator.redo(options);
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
      options?: HistoryCoordinatorReplayOptions
    ): Promise<HistoryCoordinatorResult> => {
      if (!realCoordinator && pendingRecords.length === 0) {
        return { status: 'empty' };
      }
      if (!realCoordinator && !loadCreateCoordinator) {
        return { status: 'blocked' };
      }
      const instance = await load();

      return instance.undo(options);
    },
    undoAction: async (entryId: string): Promise<HistoryCoordinatorResult> => {
      if (!realCoordinator && pendingRecords.length === 0) {
        return { status: 'empty' };
      }
      if (!realCoordinator && !loadCreateCoordinator) {
        return { status: 'blocked' };
      }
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
        if (revealHandler === handler) revealHandler = null;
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
