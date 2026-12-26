'use client';

import { nodesGet } from 'platejs';
import type { BoardViewState } from 'platejs/labs/board/react';
import type { useModelEditor } from 'platejs/react';

import type { BoardInstruments } from './board-instruments';
import type { BoardPlant, RenderArm } from './browser-cohorts';
import {
  type BoardCamera,
  type BoardPoint,
  type StoredNode,
  VIEWPORT,
} from './stub-board';

export type ShippedView = {
  layoutOf?: (key: string) =>
    | {
        readonly box?: BoardPoint & {
          readonly height: number;
          readonly width: number;
        };
      }
    | undefined;
  placementOf?: (key: string) => unknown;
  root: string | null;
  state: () => BoardViewState;
  subscribeShape?: (id: string, listener: () => void) => () => void;
  subscribeShapes?: (listener: () => void) => () => void;
};

export type ProductionHandle = {
  dragFrame: string | null;
  layer: HTMLElement | null;
  unheard: boolean;
  view: ShippedView | null;
  wheels: number;
};

export type ProductionConfig = Readonly<{
  arm: RenderArm;
  camera: BoardCamera;
  plant: BoardPlant | null;
}>;

export type ProductionViewport = {
  readonly mountedKeys: ReadonlySet<string>;
  readonly [key: string]: unknown;
};

const DROP_MS = 40;

let stopObservingTree: (() => void) | null = null;

export const observeIndexTree = (
  stats: BoardInstruments['stats'],
  onIndexSync: () => void
) => {
  stopObservingTree?.();

  let lastSyncId: number | undefined;

  const observerKey = Symbol.for('platejs.boardIndexTreeObservers');
  const observerHost = globalThis as Record<
    symbol,
    | Set<
        (event: {
          op: 'insert' | 'load' | 'remove' | 'search' | 'update';
          syncId?: number;
        }) => void
      >
    | undefined
  >;
  let observers = observerHost[observerKey];

  if (!observers) {
    observers = new Set();
    observerHost[observerKey] = observers;
  }
  const listener = (event: {
    op: 'insert' | 'load' | 'remove' | 'search' | 'update';
    syncId?: number;
  }) => {
    if (event.op === 'search') {
      stats.visibilityRecomputes += 1;

      return;
    }
    if (event.syncId !== undefined && event.syncId !== lastSyncId) {
      lastSyncId = event.syncId;
      stats.indexBuilds += 1;
      onIndexSync();
    }
  };

  observers.add(listener);
  stopObservingTree = () => {
    observers.delete(listener);
  };
};

export const createViewInstrumenter = ({
  instruments,
  plant,
}: Readonly<{
  instruments: BoardInstruments;
  plant: BoardPlant | null;
}>) => {
  const { readTick, subscribeTick } = instruments;
  const instrumented = new WeakSet<ShippedView>();
  const layoutPlant =
    plant === 'shape-render' ||
    plant === 'pan-render' ||
    plant === 'aim-render' ||
    plant === 'write-render';

  return (view: ShippedView) => {
    if (!layoutPlant || instrumented.has(view)) return;
    instrumented.add(view);

    const { layoutOf, placementOf, subscribeShape, subscribeShapes } = view;
    if (!layoutOf || !placementOf || !subscribeShape || !subscribeShapes) {
      return;
    }

    const copies = new Map<
      string,
      { copy: ReturnType<typeof layoutOf>; from: unknown; tick: number }
    >();
    const placementCopies = new Map<
      string,
      { copy: ReturnType<typeof placementOf>; from: unknown; tick: number }
    >();

    view.subscribeShapes = (listener) => {
      const shapes = subscribeShapes(listener);
      const ticks = subscribeTick(listener);

      return () => {
        shapes();
        ticks();
      };
    };
    view.subscribeShape = (id, listener) => {
      const shape = subscribeShape(id, listener);
      const ticks = subscribeTick(listener);

      return () => {
        shape();
        ticks();
      };
    };
    view.layoutOf = (key) => {
      const layout = layoutOf(key);
      const tick = readTick();
      const held = copies.get(key);

      if (!layout || tick === 0) return layout;
      if (held?.from === layout && held.tick === tick) return held.copy;

      const copy = { ...layout };

      copies.set(key, { copy, from: layout, tick });

      return copy;
    };
    view.placementOf = (key) => {
      const placement = placementOf(key);
      const tick = readTick();
      const held = placementCopies.get(key);

      if (!placement || tick === 0) return placement;
      if (held?.from === placement && held.tick === tick) return held.copy;

      const copy = { ...placement };

      placementCopies.set(key, { copy, from: placement, tick });

      return copy;
    };
  };
};

const meets = (camera: BoardCamera) => {
  const view = {
    maxX: camera.x + VIEWPORT.width / camera.zoom,
    maxY: camera.y + VIEWPORT.height / camera.zoom,
    minX: camera.x,
    minY: camera.y,
  };

  return {
    box: (box: BoardPoint & { height: number; width: number }) =>
      box.x <= view.maxX &&
      box.x + box.width >= view.minX &&
      box.y <= view.maxY &&
      box.y + box.height >= view.minY,
    point: (point: BoardPoint) =>
      point.x >= view.minX &&
      point.x <= view.maxX &&
      point.y >= view.minY &&
      point.y <= view.maxY,
  };
};

export const applyPlantedViewport = ({
  editor,
  handle,
  plant,
  plantWork,
  viewport,
}: Readonly<{
  editor: ReturnType<typeof useModelEditor>;
  handle: ProductionHandle;
  plant: BoardPlant | null;
  plantWork: BoardInstruments['plantWork'];
  viewport: ProductionViewport;
}>): ProductionViewport => {
  const { view } = handle;

  if (!view) return viewport;
  if (plant === 'cull-endpoints') {
    const sees = meets(view.state().camera).point;
    const kept = [...viewport.mountedKeys].filter((key) => {
      const node = nodesGet(editor, key)?.[0] as StoredNode | undefined;

      if (node?.start && node.end && !sees(node.start) && !sees(node.end)) {
        plantWork.endpointCulls += 1;

        return false;
      }

      return true;
    });

    return { ...viewport, mountedKeys: new Set(kept) };
  }
  if (plant === 'late-motion' && handle.unheard) {
    const inView = meets(view.state().camera).box;
    const kept = [...viewport.mountedKeys].filter((key) => {
      const box = view.layoutOf?.(key)?.box;

      return box !== undefined && inView(box);
    });

    if (kept.length < viewport.mountedKeys.size) plantWork.lateMotion += 1;

    return { ...viewport, mountedKeys: new Set(kept) };
  }
  if (plant === 'drag-members-unmount' && handle.dragFrame) {
    const kept = [...viewport.mountedKeys].filter((key) => {
      const node = nodesGet(editor, key)?.[0] as StoredNode | undefined;

      if (node?.place?.frame !== handle.dragFrame) return true;
      plantWork.unmountedMembers += 1;

      return false;
    });

    return { ...viewport, mountedKeys: new Set(kept) };
  }

  return viewport;
};

export const installProductionPlants = ({
  frameType,
  getCameraWrite,
  handle,
  host,
  instruments,
  onReindex,
  plant,
}: Readonly<{
  frameType: string;
  getCameraWrite: () => (camera: BoardCamera) => void;
  handle: ProductionHandle;
  host: HTMLElement;
  instruments: BoardInstruments;
  onReindex: () => void;
  plant: BoardPlant | null;
}>) => {
  const { bumpShapeTick, busyWait, plantWork } = instruments;

  const onWheel = () => {
    handle.wheels += 1;
    if (plant === 'late-motion') {
      handle.unheard = true;
      requestAnimationFrame(() => {
        handle.unheard = false;
      });
    }
    if (plant === 'pan-render') bumpShapeTick();
    if (plant === 'camera-write' && handle.view) {
      plantWork.cameraWrites += 1;
      getCameraWrite()(handle.view.state().camera);
    }
    if (plant === 'drop' && handle.wheels % 10 === 0) {
      plantWork.droppedFrames += 1;
      busyWait(DROP_MS);
    }
  };
  let seen = 0;
  // Window capture runs before the view's own listener on the surface.
  const onCaptureWheel = (event: WheelEvent) => {
    if (!(event.target instanceof Node) || !host.contains(event.target)) {
      return;
    }
    seen += 1;
    if (plant === 'ignore' || (plant === 'skip' && seen % 2 === 0)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (plant === 'ignore') plantWork.ignoredEvents += 1;
      else plantWork.skippedUpdates += 1;
    }
  };

  const onDragDown = (event: PointerEvent) => {
    const shape =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-shape-type]')
        : null;
    const frame =
      shape && frameType && shape.dataset.shapeType === frameType
        ? shape
        : null;

    handle.dragFrame =
      frame && host.contains(frame) ? (frame.dataset.shapeId ?? null) : null;
    if (handle.dragFrame && plant === 'drag-members-unmount') {
      onReindex();
    }
  };
  const onDragUp = () => {
    handle.dragFrame = null;
  };
  const swallowTimedMove = (event: PointerEvent) => {
    if (!handle.dragFrame) return;
    event.stopImmediatePropagation();
    plantWork.ignoredEvents += 1;
  };
  const onMovedPreview = () => {
    const id = handle.dragFrame;

    if (!id) return;
    if (plant === 'drag-render') {
      plantWork.dragRenders += 1;
      bumpShapeTick();
    }
    if (plant === 'drag-members-still') {
      for (const member of host.querySelectorAll<HTMLElement>(
        `[data-frame="${id}"]`
      )) {
        const placed = member.parentElement;

        if (!placed) continue;
        placed.style.translate = '';
        plantWork.stillMembers += 1;
      }
    }
  };
  const drags = plant?.startsWith('drag-') ?? false;

  host.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('wheel', onCaptureWheel, {
    capture: true,
    passive: false,
  });
  if (drags) {
    window.addEventListener('pointerdown', onDragDown, true);
    window.addEventListener('pointerup', onDragUp, true);
    if (plant === 'drag-ignore') {
      document.addEventListener('pointermove', swallowTimedMove, true);
    }
    window.addEventListener('pointermove', onMovedPreview);
  }

  return () => {
    host.removeEventListener('wheel', onWheel);
    window.removeEventListener('wheel', onCaptureWheel, { capture: true });
    window.removeEventListener('pointerdown', onDragDown, true);
    window.removeEventListener('pointerup', onDragUp, true);
    document.removeEventListener('pointermove', swallowTimedMove, true);
    window.removeEventListener('pointermove', onMovedPreview);
  };
};
