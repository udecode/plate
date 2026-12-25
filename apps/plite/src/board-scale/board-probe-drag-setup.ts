'use client';

import { nodesSet } from 'platejs';

import type { ProbeContext } from './board-probe-context';
import {
  lined,
  nextFrame,
  SNAP_TARGET_SCREEN_PX,
  viewRect,
} from './board-probe-geometry';
import { shapeBox } from './board-renderer';
import type { StoredNode } from './stub-board';

export const createArrowCorruptor = (ctx: ProbeContext) => {
  const { plantWork, shapeElement } = ctx;
  let frozen: MutationObserver | null = null;

  const freezeArrows = (ids: readonly string[]) => {
    const held = new Map<Element, string>();

    for (const id of ids) {
      const path = shapeElement(id)?.querySelector('svg path');
      const d = path?.getAttribute('d') ?? '';

      if (path && d) held.set(path, d);
    }
    frozen = new MutationObserver(() => {
      for (const [path, value] of held) {
        if (path.getAttribute('d') === value) continue;
        path.setAttribute('d', value);
        plantWork.frozenArrowWrites += 1;
      }
    });
    for (const path of held.keys()) {
      frozen.observe(path, { attributeFilter: ['d'], attributes: true });
    }
  };

  const corruptArrows = (
    mode: 'diagonal' | 'reverse',
    ids: readonly string[]
  ) => {
    const paths = ids.flatMap((id) => {
      const path = shapeElement(id)?.querySelector('svg path');

      return path ? [path] : [];
    });
    const written = new Map<Element, string>();
    const rewrite = (path: Element) => {
      const d = path.getAttribute('d') ?? '';

      if (!d || written.get(path) === d) return;
      const match = /^M([^\s]+) ([^\s]+)L([^\s]+) ([^\s]+)$/.exec(d);

      if (!match) return;
      const [, sx, sy, ex, ey] = match;
      const next =
        mode === 'reverse'
          ? `M${ex} ${ey}L${sx} ${sy}`
          : `M${sx} ${ey}L${ex} ${sy}`;

      written.set(path, next);
      path.setAttribute('d', next);
      if (mode === 'reverse') plantWork.reversedArrowWrites += 1;
      else plantWork.diagonalArrowWrites += 1;
    };

    frozen = new MutationObserver(() => {
      for (const path of paths) rewrite(path);
    });
    for (const path of paths) {
      rewrite(path);
      frozen.observe(path, { attributeFilter: ['d'], attributes: true });
    }
  };

  const disconnect = () => {
    frozen?.disconnect();
    frozen = null;
  };

  return { corruptArrows, disconnect, freezeArrows };
};

export const createDragSetup = (ctx: ProbeContext) => {
  const { prepared, readCamera, rootUpdate, storedBoard, surfaceRect } = ctx;

  return {
    frameGrabPoint: () => {
      const frame = document.querySelector<HTMLElement>(
        '[data-shape-type="boardFrame"]'
      );
      const rect = frame?.getBoundingClientRect();

      if (!frame || !rect) return null;
      const { zoom } = readCamera();
      const betweenMemberColumnsX = 180;
      const insideFrameEdgeBandY = 4;

      return {
        id: frame.dataset.shapeId ?? '',
        x: rect.left + betweenMemberColumnsX * zoom,
        y: rect.top + insideFrameEdgeBandY,
      };
    },

    placeSnapTargets: async (frameId: string) => {
      const surface = surfaceRect();
      const shapes = storedBoard() ?? [];
      const frame = shapes.find((shape) => shape.shapeId === frameId);

      if (!surface || !frame) throw new Error(`no frame ${frameId}`);
      const camera = readCamera();
      const view = viewRect(camera);
      const box = shapeBox(frame);
      const past = SNAP_TARGET_SCREEN_PX / camera.zoom;
      const places = [
        { x: box.x + box.width + past, y: box.y + past },
        { x: box.x + past, y: box.y + box.height + past },
      ];
      const bound = new Set(
        shapes.flatMap(({ end, start }) => [start?.shape, end?.shape])
      );
      const outOfView = (shape: StoredNode) => {
        const { height, width, x, y } = shapeBox(shape);

        return (
          x > view.right ||
          x + width < view.left ||
          y > view.bottom ||
          y + height < view.top
        );
      };
      const spare = shapes
        .flatMap((shape, index) =>
          shape.place &&
          !shape.frame &&
          shape.shapeId !== frameId &&
          shape.shapeId !== prepared.typedShapeId &&
          lined(shape) &&
          !bound.has(shape.shapeId) &&
          outOfView(shape)
            ? [index]
            : []
        )
        .slice(0, places.length);

      if (spare.length < places.length) {
        throw new Error(`only ${spare.length} spare shapes to line up with`);
      }
      rootUpdate((tx) => {
        for (const [at, index] of spare.entries()) {
          nodesSet(tx, { place: places[at] }, { at: [index] });
        }
      });
      await nextFrame();
      await nextFrame();
      const placed = spare.map((index) => shapes[index].shapeId ?? '');
      const unseen = placed.filter((shapeId) => {
        const rect = document
          .querySelector(`[data-shape-id="${shapeId}"]`)
          ?.getBoundingClientRect();

        return (
          !rect ||
          rect.left >= surface.right ||
          rect.right <= surface.left ||
          rect.top >= surface.bottom ||
          rect.bottom <= surface.top
        );
      });

      if (unseen.length > 0) {
        throw new Error(`snap targets ${unseen.join(', ')} are out of view`);
      }

      return placed;
    },
  };
};
