import type { BoardArrowEnds, BoardPlace, BoardSize } from '..';
import {
  MIN_SHAPE_SIZE,
  flooredSizeKeepingRatio,
} from '../boardRatio.internal';

export type BoardBox = BoardPlace & BoardSize;

export const sameBox = (a: BoardBox, b: BoardBox) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export const edgesOf = (boxes: readonly BoardBox[]) => {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const { height, width, x, y } of boxes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }

  return { bottom, left, right, top };
};

export const unionOf = (boxes: readonly BoardBox[]) => {
  if (!boxes.length) return null;
  const { left, top, right, bottom } = edgesOf(boxes);
  return { x: left, y: top, width: right - left, height: bottom - top };
};
export const segmentBounds = (
  a: BoardPlace,
  b: BoardPlace,
  margin: number
) => ({
  maxX: Math.max(a.x, b.x) + margin,
  maxY: Math.max(a.y, b.y) + margin,
  minX: Math.min(a.x, b.x) - margin,
  minY: Math.min(a.y, b.y) - margin,
});
export const centerOf = (box: BoardBox): BoardPlace => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

export const holds = (outer: BoardBox, inner: BoardBox) =>
  inner.x >= outer.x &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y >= outer.y &&
  inner.y + inner.height <= outer.y + outer.height;

export const spanOf = ({ end, start }: BoardArrowEnds): BoardBox => ({
  height: Math.abs(end.y - start.y),
  width: Math.abs(end.x - start.x),
  x: Math.min(start.x, end.x),
  y: Math.min(start.y, end.y),
});

/**
 * A corner of a shape's box: the one a corner handle drags, or the one the
 * keys move while S resizes a shape. The opposite corner stays where it is.
 */
export type BoardCorner = 'bottomLeft' | 'bottomRight' | 'topLeft' | 'topRight';

export const CORNERS_CLOCKWISE: readonly BoardCorner[] = [
  'bottomRight',
  'bottomLeft',
  'topLeft',
  'topRight',
];

export type BoardBoxModifiers = Readonly<{
  center: boolean;
  keepRatio: boolean;
}>;

export const draggedBox = (
  press: BoardPlace,
  pointer: BoardPlace,
  { center, keepRatio }: BoardBoxModifiers
): BoardBox => {
  const dx = pointer.x - press.x;
  const dy = pointer.y - press.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  const sides = center ? 2 : 1;
  const width = Math.max(
    MIN_SHAPE_SIZE,
    (keepRatio ? side : Math.abs(dx)) * sides
  );
  const height = Math.max(
    MIN_SHAPE_SIZE,
    (keepRatio ? side : Math.abs(dy)) * sides
  );
  const from = (at: number, by: number, length: number) => {
    if (center) return at - length / 2;

    return by < 0 ? at - length : at;
  };

  return {
    height,
    width,
    x: from(press.x, dx, width),
    y: from(press.y, dy, height),
  };
};

export const resized = (
  start: BoardBox,
  corner: BoardCorner,
  dx: number,
  dy: number,
  { center, keepRatio }: BoardBoxModifiers
): BoardBox => {
  const left = corner === 'bottomLeft' || corner === 'topLeft';
  const top = corner === 'topLeft' || corner === 'topRight';
  const sides = center ? 2 : 1;
  let width = start.width + (left ? -dx : dx) * sides;
  let height = start.height + (top ? -dy : dy) * sides;

  if (keepRatio && start.width > 0 && start.height > 0) {
    const across = width / start.width;
    const down = height / start.height;

    ({ height, width } =
      Math.abs(across - 1) > Math.abs(down - 1)
        ? flooredSizeKeepingRatio(start, 'width', width)
        : flooredSizeKeepingRatio(start, 'height', height));
  } else {
    width = Math.max(MIN_SHAPE_SIZE, width);
    height = Math.max(MIN_SHAPE_SIZE, height);
  }

  if (center) {
    return {
      height,
      width,
      x: start.x + (start.width - width) / 2,
      y: start.y + (start.height - height) / 2,
    };
  }

  return {
    height,
    width,
    x: left ? start.x + (start.width - width) : start.x,
    y: top ? start.y + (start.height - height) : start.y,
  };
};
