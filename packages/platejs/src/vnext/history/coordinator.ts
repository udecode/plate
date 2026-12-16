import type { HistoryReplayPortApi } from '../core';

export interface HistoryCoordinatorResult {
  readonly handled: boolean;
  readonly scopeId?: string;
}

export interface HistoryCoordinatorEnsureMountedResult {
  readonly mounted: boolean;
  readonly scopeId: string;
}

export interface HistoryCoordinator {
  readonly attach: (
    scopeId: string,
    history: HistoryReplayPortApi
  ) => () => void;
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly ensureMounted: (
    scopeId: string
  ) => Promise<HistoryCoordinatorEnsureMountedResult>;
  readonly redo: () => HistoryCoordinatorResult;
  readonly setActive: (scopeId: string | null) => void;
  readonly undo: () => HistoryCoordinatorResult;
}

export function createHistoryCoordinator(): HistoryCoordinator {
  const scopes = new Map<string, HistoryReplayPortApi>();
  let activeScopeId: string | null = null;
  const resolveActive = (): [string, HistoryReplayPortApi] | null => {
    if (activeScopeId !== null) {
      const active = scopes.get(activeScopeId);
      return active ? [activeScopeId, active] : null;
    }
    const first = scopes.entries().next().value;
    return first ?? null;
  };
  return {
    attach: (scopeId, history) => {
      scopes.set(scopeId, history);
      activeScopeId ??= scopeId;
      return () => {
        if (scopes.get(scopeId) === history) scopes.delete(scopeId);
        if (activeScopeId === scopeId) activeScopeId = null;
      };
    },
    canRedo: () => resolveActive()?.[1].canRedo() ?? false,
    canUndo: () => resolveActive()?.[1].canUndo() ?? false,
    ensureMounted: (scopeId) =>
      Promise.resolve({
        mounted: scopes.has(scopeId),
        scopeId,
      }),
    redo: () => {
      const target = resolveActive();
      if (!target) return { handled: false };
      return { handled: target[1].redo(), scopeId: target[0] };
    },
    setActive: (scopeId) => {
      activeScopeId = scopeId;
    },
    undo: () => {
      const target = resolveActive();
      if (!target) return { handled: false };
      return { handled: target[1].undo(), scopeId: target[0] };
    },
  };
}
