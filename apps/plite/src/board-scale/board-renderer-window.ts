'use client';

import {
  childrenGet,
  createView as createRootView,
  type NodeKey,
} from 'platejs';
import { aabbFromRect, createSpatialTree } from 'platejs/labs/board';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import type { BoardInstruments } from './board-instruments';
import {
  type BoardView,
  isViewMoving,
  type ShapeBox,
  shapeBox,
  type ShapeFields,
} from './board-renderer-geometry';
import type { BoardPlant } from './browser-cohorts';
import { type BoardCamera, type BoardPoint, VIEWPORT } from './stub-board';

const union = (left: readonly number[], right: readonly number[]) =>
  [...new Set([...left, ...right])].sort((one, other) => one - other);

const sameIndexes = (left: readonly number[], right: readonly number[]) =>
  left.length === right.length &&
  left.every((index, at) => index === right[at]);

export const createBoardWindow = ({
  editor,
  instruments,
  plant,
  setCamera,
  view,
}: Readonly<{
  editor: ReturnType<typeof useEditor>;
  instruments: BoardInstruments;
  plant: BoardPlant | null;
  setCamera: (view: BoardView, next: BoardCamera) => void;
  view: BoardView;
}>) => {
  const { plantWork, stats } = instruments;
  const rootView = createRootView(editor, { root: view.root });
  const tree = createSpatialTree<number>();
  let children: readonly ShapeFields[] | null = null;
  let geometry: ReadonlyArray<readonly unknown[]> = [];
  let boxes: readonly ShapeBox[] = [];
  let framed = new Map<string, number[]>();
  let shown: readonly number[] = [];
  let keys: ReadonlySet<NodeKey> = new Set();
  let heardMoving = false;
  const moving = () =>
    plant === 'late-motion' ? heardMoving : isViewMoving(view);

  const search = () => {
    stats.visibilityRecomputes += 1;
    const { camera, drag } = view;
    const seen = {
      maxX: camera.x + VIEWPORT.width / camera.zoom,
      maxY: camera.y + VIEWPORT.height / camera.zoom,
      minX: camera.x,
      minY: camera.y,
    };
    const hits = new Set(tree.queryViewport(seen));

    if (plant === 'cull-endpoints') {
      const sees = (point: BoardPoint) =>
        point.x >= seen.minX &&
        point.x <= seen.maxX &&
        point.y >= seen.minY &&
        point.y <= seen.maxY;

      for (const index of hits) {
        const { end, start } = children?.[index] ?? {};

        if (start && end && !sees(start) && !sees(end)) {
          hits.delete(index);
          plantWork.endpointCulls += 1;
        }
      }
    }
    if (drag) {
      const { dx, dy, id } = drag;

      for (const index of framed.get(id) ?? []) {
        const box = boxes[index];
        const x = box.x + dx;
        const y = box.y + dy;

        if (
          x <= seen.maxX &&
          x + box.width >= seen.minX &&
          y <= seen.maxY &&
          y + box.height >= seen.minY
        ) {
          hits.add(index);
        }
        if (
          plant === 'drag-members-unmount' &&
          children?.[index]?.shapeId !== id &&
          hits.delete(index)
        ) {
          plantWork.unmountedMembers += 1;
        }
      }
    }

    return [...hits].sort((left, right) => left - right);
  };

  const sync = () => {
    const next = childrenGet(rootView) as readonly ShapeFields[];

    if (next === children) return false;
    stats.geometryScans += 1;
    const previous = children;

    children = next;
    const nextGeometry = next.map((shape) => [
      shape.shapeId,
      shape.place,
      shape.size,
      shape.start,
      shape.end,
    ]);
    const same =
      nextGeometry.length === geometry.length &&
      nextGeometry.every((parts, index) =>
        parts.every((part, slot) => part === geometry[index][slot])
      );

    geometry = nextGeometry;
    if (same) return false;
    stats.indexBuilds += 1;
    if (plant === 'late-motion' && isViewMoving(view) && !heardMoving) {
      plantWork.lateMotion += 1;
    }
    // In WebKit each unmount redraws every mounted shape, so a reindex
    // while the view moves keeps what is mounted, mapped by id.
    if (moving() && previous) {
      const indexOf = new Map(
        next.map((shape, index) => [shape.shapeId, index])
      );

      shown = shown.flatMap((index) => {
        const moved = indexOf.get(previous[index]?.shapeId);

        return moved === undefined ? [] : [moved];
      });
    } else {
      shown = [];
    }
    boxes = next.map(shapeBox);
    framed = new Map();
    next.forEach((shape, index) => {
      for (const id of [shape.shapeId, shape.frame]) {
        if (id === undefined) continue;
        const members = framed.get(id);
        if (members) members.push(index);
        else framed.set(id, [index]);
      }
    });
    tree.load(
      boxes.map((box, index) => ({
        bounds: aabbFromRect(box),
        id: index,
      }))
    );

    return true;
  };

  const refresh = () => {
    const found = search();
    const next = moving() ? union(shown, found) : found;

    if (sameIndexes(next, shown)) return false;
    shown = next;
    keys = new Set(
      shown.flatMap((index) => {
        const key = rootView.key([index]);

        return key === null ? [] : [key];
      })
    );

    return true;
  };

  sync();
  refresh();

  const viewport = () => ({
    mountedKeys: keys,
    reveal: (path: readonly number[]) => {
      const box = boxes[path[0] ?? -1];

      if (!box) return false;
      setCamera(view, {
        ...view.camera,
        x: box.x + box.width / 2 - VIEWPORT.width / 2 / view.camera.zoom,
        y: box.y + box.height / 2 - VIEWPORT.height / 2 / view.camera.zoom,
      });
      refresh();

      return true;
    },
  });

  return {
    follow: () => {
      if (!sync()) return false;
      refresh();

      return true;
    },
    viewport,
    view: (viewMoving: boolean) => {
      heardMoving = viewMoving;

      return refresh();
    },
  };
};

export const useBoardWindow = ({
  instruments,
  placeDragged,
  plant,
  queuedRenders,
  setCamera,
  view,
}: Readonly<{
  instruments: BoardInstruments;
  placeDragged: (view: BoardView) => void;
  plant: BoardPlant | null;
  queuedRenders: Set<BoardView>;
  setCamera: (view: BoardView, next: BoardCamera) => void;
  view: BoardView;
}>) => {
  'use no memo';
  const editor = useEditor();
  const [boardWindow] = React.useState(() =>
    createBoardWindow({ editor, instruments, plant, setCamera, view })
  );
  const [, rerender] = React.useReducer((count: number) => count + 1, 0);

  React.useLayoutEffect(() => {
    queuedRenders.delete(view);
    if (view.drag) placeDragged(view);
  });
  React.useEffect(() => {
    const onView = (moving: boolean) => {
      if (!boardWindow.view(moving)) return;
      queuedRenders.add(view);
      rerender();
    };

    view.listeners.add(onView);
    const unsubscribeCommit = editor.subscribeCommit(({ changed }) => {
      if (
        (changed.hasAny('properties') ||
          changed.hasAny('structure') ||
          changed.hasAny('replace')) &&
        boardWindow.follow()
      ) {
        rerender();
      }
    });

    return () => {
      view.listeners.delete(onView);
      unsubscribeCommit();
    };
  }, [boardWindow, editor, queuedRenders, view]);

  return boardWindow.viewport();
};
