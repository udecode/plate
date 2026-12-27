import type { BoardPlace } from '..';
import { type ElementNode, isElementNode, type NodeKey } from '../../core';
import {
  type BoardArrowEnds,
  type BoardArrowTarget,
  boardOutlineOf,
} from '../boardArrow.internal';
import type { BoardShapeLayout } from '../boardIndex.internal';
import {
  boardInkIn,
  type BoardInkPoint,
  type BoardStrokePoints,
  boardStrokeRadius,
} from '../boardStroke.internal';
import type { BoardStyleSize } from '../boardStyle.internal';
import type { BoardTypes } from '../boardTypes.internal';
import { lineSide, segmentGap } from '../penStroke.internal';
import type { BoardBox } from './boardBounds.internal';

/** How many screen pixels past its line a press still reaches a stroke. */
export const INK_SLOP_PX = 6;

/**
 * Whether the segment from board point `from` to `to` passes over the line
 * through `ink`, or within `INK_SLOP_PX` screen pixels of it at `zoom`. A
 * press passes its point as both `from` and `to`.
 */
const onInk = (
  ink: readonly BoardInkPoint[],
  from: BoardPlace,
  to: BoardPlace,
  zoom: number,
  strokeWidth: BoardStyleSize = 'm'
) => {
  const slop = INK_SLOP_PX / zoom;
  const minX = Math.min(from.x, to.x);
  const maxX = Math.max(from.x, to.x);
  const minY = Math.min(from.y, to.y);
  const maxY = Math.max(from.y, to.y);
  let previous: (BoardPlace & { radius: number }) | undefined;

  for (const [x, y, pressure] of ink) {
    const point = {
      radius: boardStrokeRadius(pressure, strokeWidth),
      x,
      y,
    };
    const start = previous ?? point;
    const reach = Math.max(point.radius, start.radius) + slop;

    previous = point;
    if (
      Math.min(start.x, x) - reach > maxX ||
      Math.max(start.x, x) + reach < minX ||
      Math.min(start.y, y) - reach > maxY ||
      Math.max(start.y, y) + reach < minY
    ) {
      continue;
    }
    if (segmentGap(from, to, start, point) <= reach) return true;
  }

  return false;
};

const FRAME_EDGE_PX = 8;
const drawnInk = new WeakMap<BoardShapeLayout, readonly BoardInkPoint[]>();

const inkOnBoard = (layout: BoardShapeLayout, ink: BoardStrokePoints) => {
  let drawn = drawnInk.get(layout);

  if (!drawn) {
    drawn = boardInkIn(ink, layout.box, layout.strokeWidth);
    drawnInk.set(layout, drawn);
  }

  return drawn;
};

const inBox = (box: BoardBox, at: BoardPlace) =>
  at.x >= box.x &&
  at.y >= box.y &&
  at.x <= box.x + box.width &&
  at.y <= box.y + box.height;

const onFrameEdge = (box: BoardBox, at: BoardPlace, zoom: number) =>
  Math.min(
    at.x - box.x,
    at.y - box.y,
    box.x + box.width - at.x,
    box.y + box.height - at.y
  ) <
  FRAME_EDGE_PX / zoom;

// Every outline is convex, so a point inside it is on one side of each edge.
const inOutline = (outline: readonly BoardPlace[], at: BoardPlace) => {
  let side = 0;
  for (let i = 0; i < outline.length; i++) {
    const next = Math.sign(
      lineSide(outline[i], outline[(i + 1) % outline.length], at)
    );
    if (!next) continue;
    if (side && side !== next) return false;
    side = next;
  }
  return true;
};

const outlineAlong = (
  outline: readonly BoardPlace[],
  from: BoardPlace,
  to: BoardPlace,
  slop: number,
  solid: () => boolean
) =>
  outline.some(
    (start, at) =>
      segmentGap(from, to, start, outline[(at + 1) % outline.length]) <= slop
  ) ||
  ((inOutline(outline, from) || inOutline(outline, to)) && solid());

// A geo shape with no fill and no label draws only its outline, so, as in
// Excalidraw, the eraser reaches it only near that outline.
const hollow = (
  node: ElementNode | undefined,
  geoType: string | undefined,
  isEmpty: (block: ElementNode) => boolean
) =>
  node !== undefined &&
  node.type === geoType &&
  (node.fill ?? 'none') === 'none' &&
  node.children.every((block) => isElementNode(block) && isEmpty(block));

export const reaches = (
  layout: BoardShapeLayout,
  at: BoardPlace,
  zoom: number
) => {
  switch (layout.kind) {
    case 'arrow': {
      return false;
    }
    case 'frame': {
      return inBox(layout.box, at) && onFrameEdge(layout.box, at, zoom);
    }
    default: {
      return layout.ink
        ? onInk(
            inkOnBoard(layout, layout.ink),
            at,
            at,
            zoom,
            layout.strokeWidth
          )
        : inBox(layout.box, at);
    }
  }
};

export const along = (
  layout: BoardShapeLayout,
  from: BoardPlace,
  to: BoardPlace,
  zoom: number,
  arrows: ReadonlyMap<NodeKey, { drawn: BoardArrowEnds }>,
  targets: ReadonlyMap<string, BoardArrowTarget>,
  nodeOf: (key: NodeKey) => ElementNode | undefined,
  types: BoardTypes,
  isEmpty: (block: ElementNode) => boolean
) => {
  const slop = INK_SLOP_PX / zoom;

  switch (layout.kind) {
    case 'arrow': {
      const drawn = arrows.get(layout.key)?.drawn;

      return !!drawn && segmentGap(from, to, drawn.start, drawn.end) <= slop;
    }
    case 'frame': {
      return false;
    }
    default: {
      if (layout.ink) {
        return onInk(
          inkOnBoard(layout, layout.ink),
          from,
          to,
          zoom,
          layout.strokeWidth
        );
      }

      const target = targets.get(layout.id);

      return (
        !!target &&
        outlineAlong(
          boardOutlineOf(target, zoom),
          from,
          to,
          slop,
          () => !hollow(nodeOf(layout.key), types.geo(), isEmpty)
        )
      );
    }
  }
};
