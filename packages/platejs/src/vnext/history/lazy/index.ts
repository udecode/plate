import type { HistoryReplayPortApi } from '../../core';
import {
  createHistoryCoordinator,
  type HistoryCoordinator,
  type HistoryCoordinatorResult,
} from '../coordinator';

export interface HistoryAttachmentTarget {
  readonly history: HistoryReplayPortApi;
  readonly scopeId: string;
}

export type ScopedHistoryAction = 'redo' | 'undo';

export type HistoryRevealHandler = (
  scopeId: string,
  action: ScopedHistoryAction
) => Promise<boolean> | boolean;

export function createCrossPageRevealHandler(
  navigate: (scopeId: string) => Promise<boolean> | boolean
): HistoryRevealHandler {
  return (scopeId) => navigate(scopeId);
}

export async function waitForHistoryCoordinatorAttachment(
  coordinator: HistoryCoordinator,
  scopeId: string,
  timeoutMs = 2000
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() <= deadline) {
    const res = await coordinator.ensureMounted(scopeId);
    if (res.mounted) return true;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  return false;
}

export function createLazyHistoryCoordinator(options?: {
  readonly onReveal?: HistoryRevealHandler;
}) {
  const inner = createHistoryCoordinator();
  const pendingListeners = new Map<string, Set<() => void>>();

  return {
    attach: (target: HistoryAttachmentTarget) => {
      const detach = inner.attach(target.scopeId, target.history);
      const waiters = pendingListeners.get(target.scopeId);
      if (waiters) {
        for (const fn of waiters) fn();
        pendingListeners.delete(target.scopeId);
      }
      return detach;
    },
    canRedo: () => inner.canRedo(),
    canUndo: () => inner.canUndo(),
    coordinator: inner,
    async dispatch(
      action: ScopedHistoryAction,
      scopeId?: string
    ): Promise<HistoryCoordinatorResult> {
      if (scopeId) {
        if (options?.onReveal) {
          const revealed = await options.onReveal(scopeId, action);
          if (!revealed) {
            return { handled: false, scopeId };
          }
        }
        const mounted = await inner.ensureMounted(scopeId);
        if (!mounted.mounted) {
          return { handled: false, scopeId };
        }
        inner.setActive(scopeId);
      }
      return action === 'undo' ? inner.undo() : inner.redo();
    },
    setActive: (scopeId: string | null) => inner.setActive(scopeId),
  };
}
