import type { LayoutAbortSignal } from '../../../core/ports';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type PageLayoutSnapshot,
} from '../../../pagination';
import { getHostLayoutSnapshot } from './stores';

const EMPTY_SETTLED_SNAPSHOT: PageLayoutSnapshot = Object.freeze({
  converged: true,
  iterations: 0,
  pageCount: 0,
  pageGap: DEFAULT_PAGE_GAP,
  pages: [],
  settled: true,
  settings: DEFAULT_PAGE_SETTINGS,
});

export interface PaginationSettlementHandle {
  readonly dispose: () => void;
  readonly ensureSettled: (options?: {
    readonly signal?: LayoutAbortSignal;
  }) => Promise<PageLayoutSnapshot>;
  readonly isSettled: () => boolean;
  readonly notifyUserInput: () => void;
  readonly schedule: () => void;
}

const SETTLEMENT_HOSTS = new WeakMap<HTMLElement, PaginationSettlementHandle>();

export function registerPaginationSettlementHandle(
  editable: HTMLElement,
  handle: PaginationSettlementHandle
): () => void {
  SETTLEMENT_HOSTS.set(editable, handle);
  return () => {
    if (SETTLEMENT_HOSTS.get(editable) === handle) {
      SETTLEMENT_HOSTS.delete(editable);
    }
  };
}

/** Waits until deferred pagination measurements settle for an editable host and returns the settled snapshot. */
export async function paginationEnsureSettled(
  editable: HTMLElement,
  options?: { readonly signal?: LayoutAbortSignal }
): Promise<PageLayoutSnapshot> {
  if (options?.signal?.aborted) {
    throw new Error('paginationEnsureSettled aborted');
  }
  const handle = SETTLEMENT_HOSTS.get(editable);
  return handle
    ? handle.ensureSettled(options)
    : (getHostLayoutSnapshot(editable) ?? EMPTY_SETTLED_SNAPSHOT);
}

export interface CreateIdleSettlementOptions {
  readonly batchBudgetMs?: number;
  readonly flushLayoutSync?: () => void;
  readonly getSnapshot: () => PageLayoutSnapshot | null;
  readonly hasUnmeasuredBlocks: () => boolean;
  readonly measureNextBatch: (maxBudgetMs: number) => boolean;
  readonly onSettledChange?: (settled: boolean) => void;
}

export function createIdleSettlementController(
  options: CreateIdleSettlementOptions
): PaginationSettlementHandle {
  const budgetMs = Math.max(1, options.batchBudgetMs ?? 4);
  let disposed = false;
  let scheduled = false;
  let draining = false;
  let timerId: number | null = null;
  let resumeTimerId: number | null = null;
  let idleId: number | null = null;
  let lastSettled = !options.hasUnmeasuredBlocks();
  let needsSyncFlush = false;
  const waiters = new Set<{
    readonly reject: (err: unknown) => void;
    readonly resolve: (snap: PageLayoutSnapshot) => void;
    readonly signal?: LayoutAbortSignal;
  }>();

  const cancelPending = () => {
    scheduled = false;
    draining = false;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (resumeTimerId !== null) {
      clearTimeout(resumeTimerId);
      resumeTimerId = null;
    }
    if (idleId !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(idleId);
      idleId = null;
    }
  };

  const pruneAborted = () => {
    for (const w of Array.from(waiters)) {
      if (w.signal?.aborted) {
        waiters.delete(w);
        w.reject(new Error('paginationEnsureSettled aborted'));
      }
    }
  };

  const finishSettled = () => {
    if (needsSyncFlush) {
      needsSyncFlush = false;
      options.flushLayoutSync?.();
    }
    if (!lastSettled) {
      lastSettled = true;
      options.onSettledChange?.(true);
    }
    const snap = options.getSnapshot() ?? EMPTY_SETTLED_SNAPSHOT;
    for (const w of Array.from(waiters)) {
      waiters.delete(w);
      if (w.signal?.aborted) {
        w.reject(new Error('paginationEnsureSettled aborted'));
      } else w.resolve(snap);
    }
  };

  const runDrainStep = () => {
    timerId = null;
    if (disposed) {
      draining = false;
      return;
    }
    pruneAborted();
    if (waiters.size === 0) {
      draining = false;
      if (options.hasUnmeasuredBlocks()) schedule();
      return;
    }
    needsSyncFlush = true;
    if (
      !options.measureNextBatch(Math.max(budgetMs, 8)) ||
      !options.hasUnmeasuredBlocks()
    ) {
      draining = false;
      finishSettled();
      return;
    }
    timerId = setTimeout(runDrainStep, 0) as unknown as number;
  };

  const runSlice = (deadlineMs?: number) => {
    scheduled = false;
    timerId = null;
    idleId = null;
    if (disposed) return;
    pruneAborted();
    if (!options.hasUnmeasuredBlocks()) {
      finishSettled();
      return;
    }
    const limit =
      deadlineMs !== undefined
        ? Math.min(budgetMs, Math.max(1, deadlineMs))
        : budgetMs;
    needsSyncFlush = true;
    if (!options.measureNextBatch(limit) || !options.hasUnmeasuredBlocks()) {
      finishSettled();
      return;
    }
    if (lastSettled) {
      lastSettled = false;
      options.onSettledChange?.(false);
    }
    schedule();
  };

  const schedule = () => {
    if (disposed || scheduled || draining) return;
    if (!options.hasUnmeasuredBlocks()) {
      finishSettled();
      return;
    }
    if (lastSettled) {
      lastSettled = false;
      options.onSettledChange?.(false);
    }
    scheduled = true;
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback((d) => runSlice(d.timeRemaining()), {
        timeout: 120,
      });
    } else {
      timerId = setTimeout(() => runSlice(budgetMs), 0) as unknown as number;
    }
  };

  return {
    dispose: () => {
      disposed = true;
      cancelPending();
      for (const w of Array.from(waiters)) {
        waiters.delete(w);
        w.reject(new Error('Pagination controller disposed'));
      }
    },
    ensureSettled: (opts) => {
      if (disposed) {
        return Promise.reject(new Error('Pagination controller disposed'));
      }
      if (opts?.signal?.aborted) {
        return Promise.reject(new Error('paginationEnsureSettled aborted'));
      }
      if (!options.hasUnmeasuredBlocks()) {
        finishSettled();
        return Promise.resolve(options.getSnapshot() ?? EMPTY_SETTLED_SNAPSHOT);
      }
      return new Promise<PageLayoutSnapshot>((resolve, reject) => {
        waiters.add({ reject, resolve, signal: opts?.signal });
        if (!draining) {
          cancelPending();
          draining = true;
          runDrainStep();
        }
      });
    },
    isSettled: () => !options.hasUnmeasuredBlocks(),
    notifyUserInput: () => {
      if (disposed || waiters.size > 0) return;
      cancelPending();
      if (options.hasUnmeasuredBlocks()) {
        resumeTimerId = setTimeout(() => {
          resumeTimerId = null;
          if (!disposed && options.hasUnmeasuredBlocks()) schedule();
        }, 250) as unknown as number;
      }
    },
    schedule,
  };
}
