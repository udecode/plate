'use client';

import { hasPlugin } from 'platejs';
import { authoredChanges } from 'platejs/authored';

import type { ProbeContext } from './board-probe-context';
import {
  cameraFor,
  drawnBox,
  drawnEnds,
  nextFrame,
  placeError,
  shapesById,
  spanOf,
  targetsOf,
  viewRect,
} from './board-probe-geometry';
import {
  pendingShapesOf,
  readBoardWorkload,
  type SeededCrossing,
  VIEWPORT,
} from './stub-board';

export const createViewportProbe = (ctx: ProbeContext) => {
  const {
    boardLayer,
    boardStats,
    editor,
    isMounted,
    prepared,
    query,
    readCamera,
    shapeElements,
    storedBoard,
    storedValue,
    surfaceRect,
    typedRoot,
  } = ctx;

  const readback = () => {
    const stored = storedValue();

    if (!prepared.typedShapeId) {
      return { blocks: stored.children.length, collaboration: false };
    }

    const surface = document.querySelector<HTMLElement>(
      `[data-board="${typedRoot}"]`
    );
    const size = surface?.getBoundingClientRect();

    if (
      size &&
      (size.width !== VIEWPORT.width || size.height !== VIEWPORT.height)
    ) {
      throw new Error(
        `the board surface is ${size.width}x${size.height}, not ${VIEWPORT.width}x${VIEWPORT.height}`
      );
    }
    if (
      query.renderer === 'production' &&
      (boardStats.geometryScans === 0 ||
        boardStats.indexBuilds === 0 ||
        boardStats.visibilityRecomputes === 0 ||
        boardStats.renders === 0)
    ) {
      throw new Error(
        `the shipped view counted no work: ${JSON.stringify({ geometryScans: boardStats.geometryScans, indexBuilds: boardStats.indexBuilds, renders: boardStats.renders, visibilityRecomputes: boardStats.visibilityRecomputes })}`
      );
    }
    const mountedArm = surface?.dataset.renderArm;

    return {
      ...readBoardWorkload(
        stored,
        prepared.typedShapeId,
        hasPlugin(editor, 'authored')
          ? pendingShapesOf(stored, (q) => authoredChanges(editor, q))
          : [],
        readCamera(),
        false
      ),
      arm: mountedArm ?? null,
    };
  };

  const shapesInView = () => {
    const view = viewRect(readCamera());
    const shapes = storedBoard() ?? [];
    const targetOf = targetsOf(shapesById(shapes));

    return shapes.flatMap((shape) => {
      const box = drawnBox(shape, targetOf);

      return box.x <= view.right &&
        box.x + box.width >= view.left &&
        box.y <= view.bottom &&
        box.y + box.height >= view.top
        ? [shape.shapeId ?? '']
        : [];
    });
  };

  const crossingArrows = async () => {
    await nextFrame();
    await nextFrame();
    const camera = readCamera();
    const view = viewRect(camera);
    const surface = surfaceRect();
    const shapes = storedBoard() ?? [];
    const targetOf = targetsOf(shapesById(shapes));
    const sees = (point: { x: number; y: number }) =>
      point.x >= view.left &&
      point.x <= view.right &&
      point.y >= view.top &&
      point.y <= view.bottom;

    return shapes.flatMap((shape) => {
      const ends = drawnEnds(shape, targetOf);

      if (!ends || sees(ends.start) || sees(ends.end)) return [];
      const box = spanOf(ends);

      if (
        box.x > view.right ||
        box.x + box.width < view.left ||
        box.y > view.bottom ||
        box.y + box.height < view.top
      ) {
        return [];
      }
      const id = shape.shapeId ?? '';
      const element = document.querySelector<HTMLElement>(
        `[data-shape-id="${id}"]`
      );

      return [
        {
          id,
          misplaced:
            element && surface
              ? placeError({
                  camera,
                  element,
                  renderer: query.renderer,
                  shape,
                  surface,
                  targetOf,
                })
              : null,
          mounted: element !== null,
        },
      ];
    });
  };

  const misplaced = async () => {
    await nextFrame();
    await nextFrame();
    const camera = readCamera();
    const surface = surfaceRect();
    const shapes = storedBoard();
    const wrong: string[] = [];

    if (!surface || !shapes) return ['no board surface'];
    const targetOf = targetsOf(shapesById(shapes));
    const byId = new Map(
      shapes.map((shape, index) => [shape.shapeId ?? '', { index, shape }])
    );
    let lastIndex = -1;

    for (const element of shapeElements()) {
      const found = byId.get(element.dataset.shapeId ?? '');

      if (!found) continue;
      const { index, shape } = found;

      if (index <= lastIndex) {
        wrong.push(
          `${element.dataset.shapeId} mounted ${index === lastIndex ? 'twice' : 'out of stored order'}`
        );
      }
      lastIndex = index;
      const error = placeError({
        camera,
        element,
        renderer: query.renderer,
        shape,
        surface,
        targetOf,
      });

      if (error) wrong.push(error);
    }
    for (const shapeId of shapesInView()) {
      if (!isMounted(shapeId)) wrong.push(`${shapeId} in view but unmounted`);
    }

    return wrong;
  };

  const wheelPan = (dx: number, dy = 0) =>
    boardLayer()?.parentElement?.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaX: dx,
        deltaY: dy,
      })
    );

  const panBy = async (dx: number, dy = 0) => {
    wheelPan(dx, dy);
    await nextFrame();
    await nextFrame();
    await nextFrame();
  };

  const seededCrossings = async () => {
    const checked: Array<{
      arrows: Array<{
        id: string;
        misplaced: string | null;
        mounted: boolean;
        view: SeededCrossing['view'];
      }>;
      crosses: boolean;
      shapeId: string;
      view: SeededCrossing['view'];
    }> = [];

    for (const { shapeId, view } of prepared.fixture.crossings) {
      const camera = readCamera();
      const target = cameraFor(view, prepared.fixture, prepared.offset);

      if (target.zoom !== camera.zoom) {
        throw new Error(`the ${view} view's zoom differs from the camera's`);
      }
      await panBy(
        (target.x - camera.x) * camera.zoom,
        (target.y - camera.y) * camera.zoom
      );
      const arrows = await crossingArrows();

      checked.push({
        arrows: arrows.map((arrow) => ({ ...arrow, view })),
        crosses: arrows.some((arrow) => arrow.id === shapeId),
        shapeId,
        view,
      });
    }

    return checked;
  };

  const scrollToBoard = async () => {
    const surface = surfaceRect();

    if (surface) window.scrollBy(0, surface.top - 8);
    await nextFrame();
    await nextFrame();
  };

  return {
    crossingArrows,
    misplaced,
    panBy,
    readback,
    scrollToBoard,
    seededCrossings,
    shapesInView,
    wheelPan,
  };
};

export type ViewportProbe = ReturnType<typeof createViewportProbe>;
