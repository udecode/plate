'use client';

import * as React from 'react';

import type { StoredNode } from './stub-board';

type CommittedFiber = {
  alternate: CommittedFiber | null;
  child: CommittedFiber | null;
  flags: number;
  memoizedProps: { element?: StoredNode } | null;
  sibling: CommittedFiber | null;
  subtreeFlags: number;
  type: unknown;
};

declare global {
  interface Window {
    __BOARD_SCALE_COMMIT__?: (root: { current: CommittedFiber }) => void;
  }
}

/** React's flag on a fiber whose component rendered and changed this commit. */
const PERFORMED_WORK = 1;

export const createInstruments = (moving: () => boolean) => {
  const stats = {
    boardRenders: 0,
    geometryScans: 0,
    indexBuilds: 0,
    mountedNow: 0,
    mounts: 0,
    motionUnmounts: 0,
    renderedIds: new Map<string, number>(),
    renders: 0,
    updates: 0,
    valueChanges: 0,
    visibilityRecomputes: 0,
  };

  const plantWork = {
    busyMs: 0,
    cameraWrites: 0,
    deferredKeys: 0,
    diagonalArrowWrites: 0,
    dragRenders: 0,
    droppedFrames: 0,
    endpointCulls: 0,
    frozenArrowWrites: 0,
    ignoredEvents: 0,
    lateMotion: 0,
    layoutReads: 0,
    renderBumps: 0,
    reversedArrowWrites: 0,
    shapeSelectorRuns: 0,
    skippedUpdates: 0,
    stillMembers: 0,
    unmountedMembers: 0,
    viewScans: 0,
  };
  const busyWait = (ms: number) => {
    const end = performance.now() + ms;

    while (performance.now() < end) {
      // A plant's slowdown holds the thread, as real work would.
    }
    plantWork.busyMs += ms;
  };

  let tick = 0;
  const tickListeners = new Set<() => void>();
  const subscribeTick = (listener: () => void) => {
    tickListeners.add(listener);

    return () => {
      tickListeners.delete(listener);
    };
  };
  const readTick = () => tick;

  const bumpShapeTick = () => {
    tick += 1;
    plantWork.renderBumps += 1;
    for (const listener of tickListeners) listener();
  };

  const countShapeRender = (id: string, update: boolean) => {
    stats.renders += 1;
    stats.renderedIds.set(id, (stats.renderedIds.get(id) ?? 0) + 1);
    if (update) stats.updates += 1;
  };

  const useShapeMount = () => {
    'use no memo';
    React.useLayoutEffect(() => {
      stats.mounts += 1;
      stats.mountedNow += 1;

      return () => {
        stats.mountedNow -= 1;
        if (moving()) stats.motionUnmounts += 1;
      };
    }, []);
  };

  /**
   * A fiber that rendered and changed carries PerformedWork, and so does each
   * ancestor's subtree flags, so the walk enters only the branches that
   * rendered.
   */
  const countCommittedRenders = ({
    boards = [],
    shapes,
  }: Readonly<{ boards?: readonly unknown[]; shapes: readonly unknown[] }>) => {
    window.__BOARD_SCALE_COMMIT__ = (root) => {
      const counted = new Set<string>();
      const stack: Array<{ fiber: CommittedFiber; shapeId: string }> = [
        { fiber: root.current, shapeId: '' },
      ];

      while (stack.length > 0) {
        const entry = stack.pop();

        if (!entry?.fiber) continue;
        const { fiber } = entry;
        const shapeId = fiber.memoizedProps?.element?.shapeId ?? entry.shapeId;

        if (fiber.flags & PERFORMED_WORK) {
          if (shapes.includes(fiber.type)) {
            if (!shapeId || !counted.has(shapeId)) {
              if (shapeId) counted.add(shapeId);
              countShapeRender(shapeId, fiber.alternate !== null);
            }
          } else if (boards.includes(fiber.type)) {
            stats.boardRenders += 1;
          }
        }
        if (fiber.subtreeFlags & PERFORMED_WORK) {
          for (let { child } = fiber; child; child = child.sibling) {
            stack.push({ fiber: child, shapeId });
          }
        }
      }
    };
  };

  let keptAlive = false;
  const keepAliveListeners = new Set<() => void>();
  const subscribeKeepAlive = (listener: () => void) => {
    keepAliveListeners.add(listener);

    return () => {
      keepAliveListeners.delete(listener);
    };
  };
  const readKeepAlive = () => keptAlive;
  const keepAlive = () => {
    keptAlive = true;
    for (const listener of keepAliveListeners) listener();
  };
  const useKeptAlive = () =>
    React.useSyncExternalStore(
      subscribeKeepAlive,
      readKeepAlive,
      readKeepAlive
    );

  return {
    bumpShapeTick,
    busyWait,
    countCommittedRenders,
    keepAlive,
    plantWork,
    readTick,
    stats,
    subscribeTick,
    useKeptAlive,
    useShapeMount,
  };
};

export type BoardInstruments = ReturnType<typeof createInstruments>;
