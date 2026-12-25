'use client';

import type { ProbeContext } from './board-probe-context';
import {
  ABOVE_ARROWS_PX,
  fullyIn,
  lineEndKey,
  screenRect,
  viewRect,
} from './board-probe-geometry';
import { shapeBox } from './board-renderer';
import type { StoredNode } from './stub-board';

export type K2Done =
  | Readonly<{ from: string | null; kind: 'selectionMoved' }>
  | Readonly<{ arrow?: string; id: string; kind: 'boxPreviewed' }>
  | Readonly<{ arrow?: string; id: string; kind: 'boxWritten' }>
  | Readonly<{ kind: 'aimMoved' }>
  | Readonly<{ kind: 'cursorMoved' | 'selectionToggled' }>
  | Readonly<{ kind: 'shapeAdded' }>;

export type K2Arm = Readonly<{
  busyMs?: number;
  done: K2Done;
  event: 'keydown' | 'keyup' | 'pointerdown' | 'pointermove' | 'pointerup';
  key: string | null;
  planted: boolean;
  said: Readonly<{ end: string; start: string }> | null;
}>;

export type K2Sample = {
  arrowPath?: string | null;
  arrowRenders?: number;
  done?: number;
  extraMs: number;
  mounts?: number;
  result?: string;
  resultAt?: number;
  start: number;
  trusted: boolean;
  rerenderedIds?: string[];
  rerenders?: number;
  words?: string;
  wordsAt?: number;
};

const boxText = (width: number, height: number) => `${width}x${height}`;

const indexLineEnds = (shapes: readonly StoredNode[]) =>
  new Map(
    shapes.flatMap((shape) => {
      const box = shapeBox(shape);

      return shape.type === 'boardArrow'
        ? []
        : [
            [
              lineEndKey(box.x + box.width / 2, box.y + box.height / 2),
              shape.shapeId ?? '',
            ] as const,
          ];
    })
  );

export const createK2Inspector = (ctx: ProbeContext) => {
  const {
    boardHost,
    isMounted,
    prepared,
    readCamera,
    rootShapes,
    shapeElement,
    storedBoard,
    surfaceRect,
    typedView,
  } = ctx;

  let shapeAtLineEnd = new Map<string, string>();

  const aimLineEnd = () => {
    const line = boardHost()?.querySelector(
      'svg[data-board-arrow-preview] line'
    );

    return line
      ? lineEndKey(
          Number(line.getAttribute('x2')),
          Number(line.getAttribute('y2'))
        )
      : null;
  };

  const selectedShapes = () =>
    Array.from(
      boardHost()?.querySelectorAll('[data-board-shape][data-selected]') ?? [],
      (element) => element.getAttribute('data-board-shape') ?? ''
    );

  const cursorShapes = () =>
    Array.from(
      boardHost()?.querySelectorAll('[data-board-shape][data-board-cursor]') ??
        [],
      (element) => element.getAttribute('data-board-shape') ?? ''
    );

  const aimedShapeAt = (end: string) =>
    shapeAtLineEnd.get(end) ?? `line at ${end}`;

  const k2Read = (done: K2Done) => {
    if (done.kind === 'boxPreviewed') {
      const placed = shapeElement(done.id)?.parentElement;

      return placed
        ? boxText(
            Number.parseFloat(placed.style.width),
            Number.parseFloat(placed.style.height)
          )
        : null;
    }
    if (done.kind === 'boxWritten') {
      const { size } =
        rootShapes().find((shape) => shape.shapeId === done.id) ?? {};

      return size ? boxText(size.width, size.height) : null;
    }
    if (done.kind === 'cursorMoved') {
      const ids = cursorShapes();

      return ids.length === 1 ? ids[0] : null;
    }
    if (done.kind === 'selectionToggled') {
      return selectedShapes().toSorted().join(',');
    }

    return null;
  };

  return {
    aimLineEnd,
    aimedShapeAt,
    cursorShapes,
    k2Read,
    selectedShapes,

    k2Setup: () => {
      const shapes = storedBoard() ?? [];
      const camera = readCamera();
      const view = viewRect(camera);
      const surface = surfaceRect();

      if (!surface) throw new Error('no board surface for K2');
      const middle = {
        x: (view.left + view.right) / 2,
        y: (view.top + view.bottom) / 2,
      };
      const note = (shape: StoredNode | undefined): shape is StoredNode =>
        shape?.type === 'boardNote' &&
        shape.shapeId !== prepared.typedShapeId &&
        fullyIn(shapeBox(shape), view) &&
        isMounted(shape.shapeId ?? '');
      let best: { at: number; distance: number } | null = null;

      for (let at = 1; at < shapes.length - 1; at++) {
        const [left, start, right] = shapes.slice(at - 1, at + 2);

        if (!note(left) || !note(start) || !note(right)) continue;
        const [l, s, r] = [left, start, right].map(shapeBox);

        if (l.y !== s.y || r.y !== s.y || !(l.x < s.x && s.x < r.x)) continue;
        const distance = Math.hypot(
          s.x + s.width / 2 - middle.x,
          s.y + s.height / 2 - middle.y
        );

        if (!best || distance < best.distance) best = { at, distance };
      }
      if (!best) {
        throw new Error('K2 found no note in view with notes on both sides');
      }
      const boundTo = new Map<string, StoredNode[]>();

      for (const shape of shapes) {
        for (const id of [shape.start?.shape, shape.end?.shape]) {
          if (id) boundTo.set(id, [...(boundTo.get(id) ?? []), shape]);
        }
      }
      let loneArrowNote: {
        arrow: StoredNode;
        distance: number;
        shape: StoredNode;
      } | null = null;

      for (const shape of shapes) {
        const [arrow, ...more] = boundTo.get(shape.shapeId ?? '') ?? [];

        if (
          !note(shape) ||
          !arrow ||
          more.length > 0 ||
          arrow.start?.shape !== shape.shapeId ||
          !isMounted(arrow.shapeId ?? '')
        ) {
          continue;
        }
        const box = shapeBox(shape);
        const distance = Math.hypot(
          box.x + box.width / 2 - middle.x,
          box.y + box.height / 2 - middle.y
        );

        if (!loneArrowNote || distance < loneArrowNote.distance) {
          loneArrowNote = { arrow, distance, shape };
        }
      }
      if (!loneArrowNote) {
        throw new Error(
          'K3 found no note in view whose one bound arrow starts on it'
        );
      }
      const resizeBox = shapeBox(loneArrowNote.shape);
      const z = screenRect(resizeBox, surface, camera);
      shapeAtLineEnd = indexLineEnds(shapes);
      const [left, start, right] = shapes.slice(best.at - 1, best.at + 2);
      const startBox = shapeBox(start);
      const rightBox = shapeBox(right);
      const s = screenRect(startBox, surface, camera);
      const r = screenRect(rightBox, surface, camera);
      const startMiddle = {
        x: startBox.x + startBox.width / 2,
        y: startBox.y + startBox.height / 2,
      };
      const freeKeySteps = {
        x: Math.round(
          (startBox.x + startBox.width + rightBox.x) / 2 - startMiddle.x
        ),
        y: Math.round(startBox.y + ABOVE_ARROWS_PX - startMiddle.y),
      };
      const freePoint = {
        x: startMiddle.x + freeKeySteps.x,
        y: startMiddle.y + freeKeySteps.y,
      };

      return {
        freePoint,
        freeScreen: {
          x: surface.left + (freePoint.x - camera.x) * camera.zoom,
          y: surface.top + (freePoint.y - camera.y) * camera.zoom,
        },
        freeKeySteps,
        gapAboveArrows: {
          x: (s.right + r.left) / 2,
          y: s.top + ABOVE_ARROWS_PX,
        },
        left: left.shapeId ?? '',
        places: {
          [left.shapeId ?? '']: best.at,
          [right.shapeId ?? '']: best.at + 2,
          [start.shapeId ?? '']: best.at + 1,
        },
        resize: {
          arrow: loneArrowNote.arrow.shapeId ?? '',
          start: loneArrowNote.shape.shapeId ?? '',
          startBox: resizeBox,
          startGrab: { x: z.left + 6, y: z.top + 6 },
        },
        right: right.shapeId ?? '',
        rightCenter: { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 },
        rightMiddle: {
          x: rightBox.x + rightBox.width / 2,
          y: rightBox.y + rightBox.height / 2,
        },
        start: start.shapeId ?? '',
        startBox,
        startCenter: { x: (s.left + s.right) / 2, y: (s.top + s.bottom) / 2 },
        startGrab: { x: s.left + 6, y: s.top + 6 },
        total: shapes.length,
        zoom: camera.zoom,
      };
    },

    k2State: () => {
      const end = aimLineEnd();
      const view = typedView();

      return {
        aimed: end === null ? null : aimedShapeAt(end),
        cursor: cursorShapes(),
        onTarget:
          document.activeElement?.hasAttribute('data-board-focus') ?? false,
        selected: selectedShapes(),
        tool: view && 'tool' in view ? (view.tool ?? null) : null,
      };
    },

    k2Count: () => rootShapes().length,

    k2Shape: (id: string) => {
      const shapes = storedBoard() ?? [];
      const shape = shapes.find((each) => each.shapeId === id);

      if (!shape) return null;
      const boxOf = (targetId: string | undefined) => {
        const target = targetId
          ? shapes.find((each) => each.shapeId === targetId)
          : undefined;

        return target?.place && target.size
          ? { ...target.size, x: target.place.x, y: target.place.y }
          : null;
      };
      const freeEnd = shape.end && !shape.end.shape ? shape.end : null;

      return {
        box:
          shape.place && shape.size
            ? { ...shape.size, x: shape.place.x, y: shape.place.y }
            : null,
        end: shape.end?.shape ?? null,
        endAt: freeEnd ? { x: freeEnd.x, y: freeEnd.y } : null,
        endBinding: shape.end ?? null,
        endBox: boxOf(shape.end?.shape),
        start: shape.start?.shape ?? null,
        startBinding: shape.start ?? null,
        startBox: boxOf(shape.start?.shape),
        type: shape.type ?? '',
      };
    },

    k2HandlePressPoint: (id: string, corner: string) => {
      const shape = shapeElement(id);
      const handle = shape?.querySelector(`[data-board-handle="${corner}"]`);

      if (!shape || !handle) return null;
      const outer = shape.getBoundingClientRect();
      const rect = handle.getBoundingClientRect();
      const left = Math.max(outer.left, rect.left);
      const top = Math.max(outer.top, rect.top);
      const point = {
        x: (left + Math.min(outer.right, rect.right)) / 2,
        y: (top + Math.min(outer.bottom, rect.bottom)) / 2,
      };

      return document.elementFromPoint(point.x, point.y) === handle
        ? point
        : null;
    },
  };
};

export type K2Inspector = ReturnType<typeof createK2Inspector>;
