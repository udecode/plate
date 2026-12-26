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

/** Idle-settlement controller handle registered per paginated editable host. */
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

/** Registers an active `SwLayIdle` settlement handle for `editable`. */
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

/**
 * Cooperatively settles all unmounted blocks in a paginated document (using live
 * toroidal slot batching when virtualized) and resolves with the settled snapshot.
 * Used as an explicit barrier before Print/PDF export, TOC, or PAGEREF reads.
 */
export async function paginationEnsureSettled(
  editable: HTMLElement,
  options?: { readonly signal?: LayoutAbortSignal }
): Promise<PageLayoutSnapshot> {
  if (options?.signal?.aborted) {
    throw new Error('paginationEnsureSettled aborted');
  }
  const handle = SETTLEMENT_HOSTS.get(editable);
  if (handle) {
    return handle.ensureSettled(options);
  }
  const snap = getHostLayoutSnapshot(editable);
  if (snap) {
    return snap;
  }
  return EMPTY_SETTLED_SNAPSHOT;
}

export interface CreateIdleSettlementOptions {
  readonly batchBudgetMs?: number;
  readonly getSnapshot: () => PageLayoutSnapshot | null;
  readonly hasUnmeasuredBlocks: () => boolean;
  readonly measureNextBatch: (maxBudgetMs: number) => boolean;
  readonly onSettledChange?: (settled: boolean) => void;
}

/**
 * `SwLayIdle`-style background settlement scheduler: pins and measures unmounted
 * blocks in `<= 4 ms` idle slices, aborts immediately on user input, and yields
 * exact `settled: true` snapshots to `ensureSettled()` barriers.
 */
export function createIdleSettlementController(
  options: CreateIdleSettlementOptions
): PaginationSettlementHandle {
  const budgetMs = Math.max(1, options.batchBudgetMs ?? 4);
  let disposed = false;
  let scheduled = false;
  let timerId: number | null = null;
  let idleId: number | null = null;
  let lastSettled = !options.hasUnmeasuredBlocks();
  const waiters = new Set<{
    readonly reject: (err: unknown) => void;
    readonly resolve: (snap: PageLayoutSnapshot) => void;
    readonly signal?: LayoutAbortSignal;
  }>();

  const cancelPending = () => {
    scheduled = false;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (idleId !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(idleId);
      idleId = null;
    }
  };

  const resolveWaiters = () => {
    const snap = options.getSnapshot() ?? EMPTY_SETTLED_SNAPSHOT;
    for (const w of Array.from(waiters)) {
      waiters.delete(w);
      if (w.signal?.aborted) {
        w.reject(new Error('paginationEnsureSettled aborted'));
      } else {
        w.resolve(snap);
      }
    }
  };

  const updateSettled = (next: boolean) => {
    if (next !== lastSettled) {
      lastSettled = next;
      options.onSettledChange?.(next);
    }
    if (next && waiters.size > 0) {
      resolveWaiters();
    }
  };

  const runSlice = (deadlineMs?: number) => {
    scheduled = false;
    timerId = null;
    idleId = null;
    if (disposed) return;

    // Reject any aborted waiters promptly.
    for (const w of Array.from(waiters)) {
      if (w.signal?.aborted) {
        waiters.delete(w);
        w.reject(new Error('paginationEnsureSettled aborted'));
      }
    }

    if (!options.hasUnmeasuredBlocks()) {
      updateSettled(true);
      return;
    }

    const sliceLimit =
      deadlineMs !== undefined
        ? Math.min(budgetMs, Math.max(1, deadlineMs))
        : budgetMs;
    const moreRemaining = options.measureNextBatch(sliceLimit);
    if (!moreRemaining || !options.hasUnmeasuredBlocks()) {
      updateSettled(true);
      return;
    }

    updateSettled(false);
    schedule();
  };

  const schedule = () => {
    if (disposed || scheduled) return;
    if (!options.hasUnmeasuredBlocks()) {
      updateSettled(true);
      return;
    }
    updateSettled(false);
    scheduled = true;
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(
        (deadline) => {
          runSlice(deadline.timeRemaining());
        },
        { timeout: 120 }
      );
    } else {
      timerId = setTimeout(() => {
        runSlice(budgetMs);
      }, 0) as unknown as number;
    }
  };

  const ensureSettled = (opts?: {
    readonly signal?: LayoutAbortSignal;
  }): Promise<PageLayoutSnapshot> => {
    if (opts?.signal?.aborted) {
      return Promise.reject(new Error('paginationEnsureSettled aborted'));
    }
    if (!options.hasUnmeasuredBlocks()) {
      updateSettled(true);
      const snap = options.getSnapshot() ?? EMPTY_SETTLED_SNAPSHOT;
      return Promise.resolve(snap);
    }
    return new Promise<PageLayoutSnapshot>((resolve, reject) => {
      const waiter = { reject, resolve, signal: opts?.signal };
      waiters.add(waiter);
      // Drain eagerly in bounded macrotask slices when an explicit barrier waits.
      cancelPending();
      const step = () => {
        if (disposed) {
          waiters.delete(waiter);
          reject(new Error('Pagination controller disposed before settlement'));
          return;
        }
        if (opts?.signal?.aborted) {
          waiters.delete(waiter);
          reject(new Error('paginationEnsureSettled aborted'));
          return;
        }
        const more = options.measureNextBatch(Math.max(budgetMs, 8));
        if (!more || !options.hasUnmeasuredBlocks()) {
          updateSettled(true);
          return;
        }
        timerId = setTimeout(step, 0) as unknown as number;
      };
      step();
    });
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
    ensureSettled,
    isSettled: () => !options.hasUnmeasuredBlocks(),
    notifyUserInput: () => {
      if (waiters.size === 0) {
        cancelPending();
      }
    },
    schedule,
  };
}
