'use client';

import { nodesSet, textInsert } from 'platejs';

import type { ProbeContext } from './board-probe-context';
import { measureFrameInterval, nextFrame } from './board-probe-geometry';
import type { ViewportProbe } from './board-probe-viewport';
import { shapeBox } from './board-renderer';
import { VIEWPORT } from './stub-board';

export const createMotionProbe = (
  ctx: ProbeContext,
  viewport: ViewportProbe
) => {
  const {
    boardLayer,
    boardStats,
    isMounted,
    prepared,
    readBoardTransform,
    readCamera,
    rootUpdate,
    shapeElements,
    storedBoard,
  } = ctx;

  return {
    peerEdit: async (text: string) => {
      const shapes = storedBoard() ?? [];
      const camera = readCamera();
      const right = camera.x + VIEWPORT.width / camera.zoom;
      const bottom = camera.y + VIEWPORT.height / camera.zoom;
      const [target] = shapes
        .map((shape, index) => ({
          box: shapeBox(shape),
          index,
          shape,
        }))
        .filter(
          ({ box, shape }) =>
            shape.type === 'boardNote' &&
            box.x > right &&
            box.y >= camera.y &&
            box.y + box.height <= bottom
        )
        .sort((left, other) => left.box.x - other.box.x);

      if (!target) throw new Error('no note right of the view to edit');
      const shapeId = target.shape.shapeId ?? '';
      const mountedBefore = isMounted(shapeId);
      const before = { ...boardStats };

      rootUpdate((tx) =>
        textInsert(tx, text, {
          at: { offset: 0, path: [target.index, 0, 0] },
        })
      );
      await nextFrame();
      await nextFrame();

      return {
        boardRenders: boardStats.boardRenders - before.boardRenders,
        dx: target.box.x + target.box.width - right + 8,
        geometryScans: boardStats.geometryScans - before.geometryScans,
        mountedBefore,
        shapeId,
        visibilityRecomputes:
          boardStats.visibilityRecomputes - before.visibilityRecomputes,
      };
    },

    moveIntoView: async (shapeId: string) => {
      const index = (storedBoard() ?? []).findIndex(
        (shape) => shape.shapeId === shapeId
      );
      const camera = readCamera();
      const before = boardStats.indexBuilds;

      rootUpdate((tx) =>
        nodesSet(
          tx,
          { place: { x: camera.x + 40, y: camera.y + 40 } },
          { at: [index] }
        )
      );
      await nextFrame();
      await nextFrame();

      return {
        indexBuilds: boardStats.indexBuilds - before,
        mounted: isMounted(shapeId),
        misplaced: await viewport.misplaced(),
      };
    },

    reindexMidPan: async (dx: number) => {
      const mounted = new Set(
        shapeElements().map((element) => element.dataset.shapeId ?? '')
      );
      const shapes = storedBoard() ?? [];
      const index = shapes.findIndex(
        (shape) =>
          shape.place !== undefined && !mounted.has(shape.shapeId ?? '')
      );
      const place = shapes[index]?.place;

      if (!place) throw new Error('no unmounted shape to move');
      const before = { ...boardStats };

      viewport.wheelPan(dx);
      rootUpdate((tx) =>
        nodesSet(tx, { place: { ...place, x: place.x + 1 } }, { at: [index] })
      );
      for (let frame = 0; frame < 4; frame++) await nextFrame();
      const inView = new Set(viewport.shapesInView());

      return {
        indexBuilds: boardStats.indexBuilds - before.indexBuilds,
        keptOutOfView: [...mounted].filter(
          (shapeId) =>
            shapeId !== prepared.typedShapeId &&
            isMounted(shapeId) &&
            !inView.has(shapeId)
        ),
        mountedBefore: mounted.size,
        motionUnmounts: boardStats.motionUnmounts - before.motionUnmounts,
      };
    },

    gesture: async (mode: 'pan' | 'zoom', durationMs: number, step: number) => {
      const layer = boardLayer();
      const surface = layer?.parentElement;

      if (!layer || !surface) throw new Error('no board surface to pan');
      const interval = await measureFrameInterval();
      const corner = surface.getBoundingClientRect();
      const start = readCamera();
      const before = { ...boardStats };
      const stamps: number[] = [];
      const wrong: string[] = [];
      let expected = { ...start };
      let frames = 0;
      const began = await nextFrame();
      let now = began;

      while (now - began < durationMs) {
        const matrix = readBoardTransform();

        if (!matrix) throw new Error('no board transform to read');
        const read = {
          x: -matrix.e / matrix.a,
          y: -matrix.f / matrix.d,
          zoom: matrix.a,
        };

        // A computed transform prints six significant digits, so the read
        // camera carries that rounding; a skipped or ignored step is whole
        // pixels or a 0.35% zoom off.
        const slack = (value: number) => 0.05 + Math.abs(value) * 2e-5;

        if (
          Math.abs(read.zoom - expected.zoom) > 2e-5 * expected.zoom ||
          Math.abs(read.x - expected.x) > slack(expected.x) ||
          Math.abs(read.y - expected.y) > slack(expected.y)
        ) {
          wrong.push(
            `frame ${frames}: camera ${JSON.stringify(read)} not ${JSON.stringify(expected)}`
          );
        }
        surface.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: corner.left,
            clientY: corner.top,
            ctrlKey: mode === 'zoom',
            deltaX: mode === 'pan' ? step : 0,
            deltaY: mode === 'zoom' ? -step : 0,
          })
        );
        expected =
          mode === 'pan'
            ? { ...expected, x: expected.x + step / expected.zoom }
            : { ...expected, zoom: expected.zoom * 2 ** (step / 100) };
        frames += 1;
        now = await nextFrame();
        stamps.push(now);
      }

      const gaps = stamps.slice(1).map((stamp, index) => stamp - stamps[index]);
      const end = readCamera();

      return {
        documentChanges: boardStats.valueChanges - before.valueChanges,
        dropped: gaps.filter((gap) => gap > 1.5 * interval).length,
        end,
        expectedEnd: expected,
        frames,
        interval,
        shapeMounts: boardStats.mounts - before.mounts,
        shapeRenders: boardStats.renders - before.renders,
        shapeUpdates: boardStats.updates - before.updates,
        start,
        visibilityRecomputes:
          boardStats.visibilityRecomputes - before.visibilityRecomputes,
        wrongFrames: wrong,
      };
    },
  };
};
