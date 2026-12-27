import { createLocalWriteQueue } from '../local-store';

/** Result returned by a revision-checked workspace document save transport. */
export type WorkspaceSaveOutcome =
  | Readonly<{
      revision: number;
      status: 'saved';
    }>
  | Readonly<{
      lastWriteId?: string | null;
      revision: number;
      status: 'conflict';
    }>;

/** Options controlling retry classification and backoff in workspace save transports. */
export type WorkspaceSaveRetryOptions = Readonly<{
  baseDelayMs?: number;
  getStatus?: (error: unknown) => number | undefined;
  maxDelayMs?: number;
  nonRetryableNames?: readonly string[];
  onOffline?: (offline: boolean) => void;
  onSignedOut?: (signedOut: boolean) => void;
  signal?: AbortSignal;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}>;

const DEFAULT_NON_RETRYABLE_NAMES = ['AbortError', 'SerovalParserError'];
const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const MAX_BACKOFF_EXPONENT = 30;
const MAX_SELF_CONFLICT_RETRIES = 3;

const defaultGetStatus = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return undefined;
  }
  const { status } = error as { status?: unknown };

  return typeof status === 'number' && Number.isFinite(status)
    ? status
    : undefined;
};

/** Returns `true` when an error represents an aborted save or retry operation. */
export const isWorkspaceSaveAbortError = (error: unknown): boolean =>
  (error instanceof Error ||
    (typeof DOMException !== 'undefined' && error instanceof DOMException)) &&
  error.name === 'AbortError';

/**
 * Classifies whether a document save failure should be retried with backoff.
 * Retries transient network errors (no HTTP status), `401`, `429`, and `5xx`,
 * while excluding abort (`Error` or `DOMException`) and serialization errors.
 */
export const isRetryableWorkspaceSaveError = (
  error: unknown,
  options?: Pick<WorkspaceSaveRetryOptions, 'getStatus' | 'nonRetryableNames'>
): boolean => {
  if (isWorkspaceSaveAbortError(error)) return false;

  const names = options?.nonRetryableNames ?? DEFAULT_NON_RETRYABLE_NAMES;

  if (
    error instanceof Error &&
    names.some((nonRetryable) => error.name === nonRetryable)
  ) {
    return false;
  }

  const status = (options?.getStatus ?? defaultGetStatus)(error);

  return (
    status === undefined || status === 401 || status === 429 || status >= 500
  );
};

const toAbortError = (signal?: AbortSignal): Error => {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('Operation aborted');
  error.name = 'AbortError';

  return error;
};

const waitWithSignal = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(toAbortError(signal));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(toAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });

/**
 * Retries a save transport with capped exponential backoff until it succeeds,
 * aborts, or fails with a non-retryable error, reporting `401` signed-out and
 * network offline transitions.
 */
export const retryWorkspaceSaveUntilDecided = async <T>(
  send: () => Promise<T>,
  options: WorkspaceSaveRetryOptions = {}
): Promise<T> => {
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
  const maxDelayMs = Math.max(
    baseDelayMs,
    options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
  );
  const getStatus = options.getStatus ?? defaultGetStatus;
  const wait = options.wait ?? waitWithSignal;
  const { nonRetryableNames, onOffline, onSignedOut, signal } = options;

  let signedOut = false;
  let offline = false;

  const clearStatuses = () => {
    if (signedOut) {
      signedOut = false;
      onSignedOut?.(false);
    }
    if (offline) {
      offline = false;
      onOffline?.(false);
    }
  };

  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();

    try {
      const result = await send();
      clearStatuses();

      return result;
    } catch (error) {
      if (
        signal?.aborted ||
        !isRetryableWorkspaceSaveError(error, { getStatus, nonRetryableNames })
      ) {
        if (!signal?.aborted) clearStatuses();
        throw error;
      }

      const status = getStatus(error);

      if (status === 401) {
        if (!signedOut) {
          signedOut = true;
          onSignedOut?.(true);
        }
        if (offline) {
          offline = false;
          onOffline?.(false);
        }
      } else if (status === undefined) {
        if (!offline) {
          offline = true;
          onOffline?.(true);
        }
      } else if (offline) {
        offline = false;
        onOffline?.(false);
      }

      const delayMs =
        baseDelayMs === 0
          ? 0
          : Math.min(
              maxDelayMs,
              baseDelayMs * 2 ** Math.min(attempt, MAX_BACKOFF_EXPONENT)
            );

      await wait(delayMs, signal);
    }
  }
};

let fallbackRequestSeq = 0;

const defaultCreateRequestId = (): string => {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }

  fallbackRequestSeq += 1;

  return `save-req-${Date.now()}-${fallbackRequestSeq}`;
};

/** Options configuring `createWorkspaceSaveQueue`. */
export type WorkspaceSaveQueueOptions<
  TSnapshot,
  TOutcome extends WorkspaceSaveOutcome = WorkspaceSaveOutcome,
> = Readonly<{
  baseDelayMs?: number;
  createRequestId?: () => string;
  getStatus?: (error: unknown) => number | undefined;
  initialRevision: number;
  maxDelayMs?: number;
  nonRetryableNames?: readonly string[];
  onConflict: () => void;
  onFailed: (error: unknown) => void;
  onOffline?: (offline: boolean) => void;
  onSaved: (
    snapshot: TSnapshot,
    outcome: Extract<TOutcome, { status: 'saved' }>
  ) => void;
  onSignedOut: (signedOut: boolean) => void;
  saveContent: (
    input: Readonly<{
      baseRevision: number;
      requestId: string;
      signal: AbortSignal;
      snapshot: TSnapshot;
    }>
  ) => Promise<TOutcome>;
  snapshot: () => TSnapshot;
}>;

/** Serialized revision-tracked save queue with retry backoff and self-conflict recovery. */
export type WorkspaceSaveQueue = Readonly<{
  destroy: () => void;
  freezeSnapshot: () => void;
  hasUnsavedWork: () => boolean;
  isConflicted: () => boolean;
  isOffline: () => boolean;
  isSaving: () => boolean;
  save: () => void;
  settled: () => Promise<void>;
  subscribe: (listener: () => void) => () => void;
  thawSnapshot: () => void;
  wakeRetry: () => void;
}>;

/**
 * Creates a serialized, coalescing document save queue backed by
 * `createLocalWriteQueue` with optimistic revision tracking, bounded
 * self-conflict recovery, wakeable backoff, and safe abortable teardown.
 */
export const createWorkspaceSaveQueue = <
  TSnapshot,
  TOutcome extends WorkspaceSaveOutcome = WorkspaceSaveOutcome,
>({
  baseDelayMs,
  createRequestId = defaultCreateRequestId,
  getStatus,
  initialRevision,
  maxDelayMs,
  nonRetryableNames,
  onConflict,
  onFailed,
  onOffline,
  onSaved,
  onSignedOut,
  saveContent,
  snapshot: readSnapshot,
}: WorkspaceSaveQueueOptions<TSnapshot, TOutcome>): WorkspaceSaveQueue => {
  const abortController = new AbortController();
  const listeners = new Set<() => void>();
  const sentIds = new Set<string>();
  const writeQueue = createLocalWriteQueue();

  let conflicted = false;
  let destroyed = false;
  let frozen: TSnapshot | null = null;
  let offline = false;
  let pendingSaves = 0;
  let revision = initialRevision;
  let saveQueued = false;
  let wakeWaiter: (() => void) | null = null;

  const notify = () => {
    if (destroyed) return;
    for (const listener of listeners) listener();
  };

  const capture = () => frozen ?? readSnapshot();

  const setOffline = (next: boolean) => {
    if (destroyed || offline === next) return;
    offline = next;
    notify();
    onOffline?.(next);
  };

  const setSignedOut = (next: boolean) => {
    if (destroyed) return;
    onSignedOut(next);
  };

  const markConflict = () => {
    if (conflicted || destroyed) return;
    conflicted = true;
    notify();
    onConflict();
  };

  const waitRetry = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(toAbortError(signal));
        return;
      }

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (wakeWaiter === onWake) {
          wakeWaiter = null;
        }
      };

      const onAbort = () => {
        cleanup();
        reject(toAbortError(signal));
      };

      const onWake = () => {
        cleanup();
        resolve();
      };

      const timer = setTimeout(onWake, ms);
      wakeWaiter = onWake;
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  const sendSave = async (selfConflictDepth = 0): Promise<void> => {
    if (conflicted || destroyed) return;

    const requestId = createRequestId();
    sentIds.add(requestId);
    const currentSnapshot = capture();

    const result = await retryWorkspaceSaveUntilDecided(
      () =>
        saveContent({
          baseRevision: revision,
          requestId,
          signal: abortController.signal,
          snapshot: currentSnapshot,
        }),
      {
        baseDelayMs,
        getStatus,
        maxDelayMs,
        nonRetryableNames,
        onOffline: setOffline,
        onSignedOut: setSignedOut,
        signal: abortController.signal,
        wait: waitRetry,
      }
    );

    if (destroyed) return;

    if (result.status === 'saved') {
      const { revision: savedRevision } = result;
      revision = savedRevision;
      sentIds.clear();
      onSaved(
        currentSnapshot,
        result as Extract<TOutcome, { status: 'saved' }>
      );
      return;
    }

    if (
      result.lastWriteId &&
      sentIds.has(result.lastWriteId) &&
      result.revision > revision &&
      selfConflictDepth < MAX_SELF_CONFLICT_RETRIES
    ) {
      const { revision: serverRevision } = result;
      revision = serverRevision;

      return sendSave(selfConflictDepth + 1);
    }

    markConflict();
  };

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      abortController.abort();
      wakeWaiter = null;
      frozen = null;
      sentIds.clear();
      listeners.clear();
    },
    freezeSnapshot: () => {
      if (destroyed) return;
      frozen = capture();
    },
    hasUnsavedWork: () => !destroyed && (pendingSaves > 0 || conflicted),
    isConflicted: () => conflicted,
    isOffline: () => !destroyed && offline,
    isSaving: () => !destroyed && !conflicted && pendingSaves > 0,
    save: () => {
      if (conflicted || destroyed || saveQueued) return;
      saveQueued = true;
      pendingSaves += 1;
      notify();
      void writeQueue.enqueue(async () => {
        saveQueued = false;
        if (destroyed) {
          pendingSaves = Math.max(0, pendingSaves - 1);
          return;
        }
        try {
          await sendSave();
        } catch (error) {
          if (!destroyed && !isWorkspaceSaveAbortError(error)) {
            onFailed(error);
          }
        } finally {
          pendingSaves = Math.max(0, pendingSaves - 1);
          notify();
        }
      });
    },
    settled: () => writeQueue.enqueue(async () => {}),
    subscribe: (listener) => {
      if (destroyed) return () => {};
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    thawSnapshot: () => {
      frozen = null;
    },
    wakeRetry: () => {
      if (!destroyed) wakeWaiter?.();
    },
  };
};
