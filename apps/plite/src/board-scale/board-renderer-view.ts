'use client';

import type { BoardInstruments } from './board-instruments';
import {
  boardPointAt,
  type BoardView,
  isViewMoving,
  panTransform,
  zoomTransform,
} from './board-renderer-geometry';
import type { BoardPlant } from './browser-cohorts';
import type { BoardCamera } from './stub-board';

const WHEEL_STEP_ZOOM = 100;
const DROP_MS = 40;

export const createViewController = ({
  camera,
  getCameraWrite,
  instruments,
  plant,
  queuedRenders,
  views,
}: Readonly<{
  camera: BoardCamera;
  getCameraWrite: () => (camera: BoardCamera) => void;
  instruments: BoardInstruments;
  plant: BoardPlant | null;
  queuedRenders: Set<BoardView>;
  views: Set<BoardView>;
}>) => {
  const { bumpShapeTick, busyWait, plantWork } = instruments;

  const createView = (root: string): BoardView => ({
    camera,
    drag: null,
    dragged: [],
    drawnZoom: camera.zoom,
    frame: 0,
    grab: null,
    layer: null,
    listeners: new Set(),
    identityAnimation: null,
    moved: false,
    root,
    zoomLayer: null,
  });

  const viewTick = (view: BoardView) => {
    const moving = view.moved;

    view.moved = false;
    view.frame = moving ? requestAnimationFrame(() => viewTick(view)) : 0;
    if (!moving) {
      view.identityAnimation?.cancel();
      view.identityAnimation = null;
      if (view.camera.zoom !== view.drawnZoom) {
        view.drawnZoom = view.camera.zoom;
        if (view.zoomLayer) {
          view.zoomLayer.style.transform = zoomTransform(view);
        }
        if (view.layer) view.layer.style.transform = panTransform(view);
      }
    }
    for (const listener of view.listeners) listener(moving);
  };

  // Blink relayerizes every paint chunk on each change to a layer's transform
  // unless the layer runs a transform animation, about 6.5 ms a frame with
  // 4,000 shapes in view. An additive identity animation keeps the camera's
  // own transform and lets Blink update the compositor's copy directly.
  const notifyView = (view: BoardView) => {
    view.moved = true;
    view.frame ||= requestAnimationFrame(() => viewTick(view));
    view.identityAnimation ??=
      view.layer?.animate(
        [
          { transform: 'translate(0px, 0px)' },
          { transform: 'translate(0px, 0px)' },
        ],
        { composite: 'add', duration: 1000, iterations: Infinity }
      ) ?? null;
  };

  // Each dragged shape gets its own translate. A custom property on the layer
  // would restyle every mounted shape on each move, and a rule rewrite
  // restyles every element in WebKit.
  const moveDragged = (view: BoardView) => {
    const { drag } = view;
    const translate = drag ? `${drag.dx}px ${drag.dy}px` : '';

    for (const element of view.dragged) {
      if (
        drag &&
        plant === 'drag-members-still' &&
        element.dataset.shapeId !== drag.id
      ) {
        plantWork.stillMembers += 1;
        continue;
      }
      element.style.translate = translate;
    }
  };

  const placeDragged = (view: BoardView) => {
    if (!view.layer) return;
    view.dragged = view.drag
      ? [
          ...view.layer.querySelectorAll<HTMLElement>(
            `[data-shape-id="${view.drag.id}"], [data-frame="${view.drag.id}"]`
          ),
        ]
      : [];
    moveDragged(view);
  };

  const followPointer = (view: BoardView) => {
    if (!view.drag || !view.grab) return;
    const at = boardPointAt(view, view.grab.pointer, view.grab.surface);

    view.drag = {
      ...view.drag,
      dx: at.x - view.grab.board.x,
      dy: at.y - view.grab.board.y,
    };
    moveDragged(view);
  };

  const setCamera = (view: BoardView, next: BoardCamera) => {
    view.camera = next;
    if (view.layer) view.layer.style.transform = panTransform(view);
    followPointer(view);
    notifyView(view);
  };

  const installGestures = (view: BoardView, surface: HTMLElement) => {
    let wheels = 0;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      wheels += 1;

      if (plant === 'ignore') {
        plantWork.ignoredEvents += 1;

        return;
      }
      if (plant === 'skip' && wheels % 2 === 0) {
        plantWork.skippedUpdates += 1;

        return;
      }

      const { camera: current } = view;
      const next = event.ctrlKey
        ? {
            ...current,
            zoom: current.zoom * 2 ** (-event.deltaY / WHEEL_STEP_ZOOM),
          }
        : {
            ...current,
            x: current.x + event.deltaX / current.zoom,
            y: current.y + event.deltaY / current.zoom,
          };

      setCamera(view, next);

      if (plant === 'pan-render') bumpShapeTick();
      if (plant === 'camera-write') {
        plantWork.cameraWrites += 1;
        getCameraWrite()(next);
      }
      if (plant === 'drop' && wheels % 10 === 0) {
        plantWork.droppedFrames += 1;
        busyWait(DROP_MS);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const frame = (event.target as Element | null)?.closest<HTMLElement>(
        '[data-shape-type="boardFrame"]'
      );
      const id = frame?.dataset.shapeId;

      if (!id || !view.layer) return;
      event.preventDefault();
      event.stopPropagation();
      surface.setPointerCapture(event.pointerId);
      const corner = surface.getBoundingClientRect();
      const pointer = { x: event.clientX, y: event.clientY };
      const surfacePoint = { x: corner.left, y: corner.top };

      view.grab = {
        board: boardPointAt(view, pointer, surfacePoint),
        pointer,
        surface: surfacePoint,
      };
      view.drag = { dx: 0, dy: 0, id };
      placeDragged(view);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!view.drag || !view.grab || !view.layer) return;
      if (plant === 'drag-ignore') {
        plantWork.ignoredEvents += 1;

        return;
      }

      view.grab = {
        ...view.grab,
        pointer: { x: event.clientX, y: event.clientY },
      };
      followPointer(view);
      notifyView(view);

      if (plant === 'drag-render') {
        plantWork.dragRenders += 1;
        bumpShapeTick();
      }
    };
    let dragEndClickPending = false;
    const onPointerUp = () => {
      if (!view.drag) return;
      view.drag = null;
      view.grab = null;
      moveDragged(view);
      view.dragged = [];
      notifyView(view);
      dragEndClickPending = true;
      setTimeout(() => {
        dragEndClickPending = false;
      }, 0);
    };
    const swallowDragEndClick = (event: MouseEvent) => {
      if (!dragEndClickPending) return;
      dragEndClickPending = false;
      event.preventDefault();
      event.stopPropagation();
    };

    surface.addEventListener('wheel', onWheel, { passive: false });
    surface.addEventListener('pointerdown', onPointerDown, true);
    surface.addEventListener('pointermove', onPointerMove);
    surface.addEventListener('pointerup', onPointerUp);
    window.addEventListener('click', swallowDragEndClick, true);

    return () => {
      surface.removeEventListener('wheel', onWheel);
      surface.removeEventListener('pointerdown', onPointerDown, true);
      surface.removeEventListener('pointermove', onPointerMove);
      surface.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('click', swallowDragEndClick, true);
    };
  };

  const attachView = (
    view: BoardView,
    layer: HTMLDivElement | null,
    zoomLayer: HTMLDivElement | null
  ) => {
    if (!layer || !zoomLayer) return undefined;
    view.layer = layer;
    view.zoomLayer = zoomLayer;
    layer.style.transform = panTransform(view);
    zoomLayer.style.transform = zoomTransform(view);
    views.add(view);

    const surface = layer.parentElement;
    const remove = surface ? installGestures(view, surface) : undefined;

    return () => {
      view.identityAnimation?.cancel();
      view.identityAnimation = null;
      view.layer = null;
      view.zoomLayer = null;
      views.delete(view);
      queuedRenders.delete(view);
      remove?.();
    };
  };

  return {
    attachView,
    createView,
    isAnyViewMoving: () => [...views].some(isViewMoving),
    placeDragged,
    setCamera,
  };
};
