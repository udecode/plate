import type { BoardArrowEnds, BoardPlace, BoardSize } from '..';
import {
  type AABB,
  aabbFromRect,
  rectFromAabb,
  aabbContains,
  aabbExpand,
  boundsOf,
  polygonBounds,
  snapBoundsMove,
  snapBoundsResize,
} from '../../spatial';

const MIN_SHAPE_SIZE = 8;
export const flooredSizeKeepingRatio = (
  size: BoardSize,
  side: keyof BoardSize,
  length: number
): BoardSize => {
  const floor = Math.min(1, MIN_SHAPE_SIZE / Math.min(size.height, size.width));

  if (length < size[side] * floor) {
    return { height: size.height * floor, width: size.width * floor };
  }

  return side === 'width'
    ? { height: (length / size.width) * size.height, width: length }
    : { height: length, width: (length / size.height) * size.width };
};

export type BoardBox = BoardPlace & BoardSize;

export const sameBox = (a: BoardBox, b: BoardBox) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export const edgesOf = (boxes: readonly BoardBox[]) =>
  boundsOf(boxes, aabbFromRect);
export const unionOf = (boxes: readonly BoardBox[]) =>
  boxes.length ? rectFromAabb(edgesOf(boxes)) : null;
export const segmentBounds = (a: BoardPlace, b: BoardPlace, margin: number) =>
  aabbExpand(polygonBounds([a, b]), margin);
export const centerOf = (box: BoardBox): BoardPlace => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

export const holds = (outer: BoardBox, inner: BoardBox) =>
  aabbContains(aabbFromRect(outer), aabbFromRect(inner));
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

type SnapField = Readonly<{
  boxesIn: (area: BoardBox) => readonly BoardBox[];
  view: BoardBox;
  zoom: number;
}>;

const snapOptions = (field: SnapField) => ({
  queryCandidates: (band: AABB) =>
    field.boxesIn(rectFromAabb(band)).map(aabbFromRect),
  viewport: aabbFromRect(field.view),
  zoom: field.zoom,
});

export const snapMove = (held: BoardBox, delta: BoardPlace, field: SnapField) =>
  snapBoundsMove({ delta, held: aabbFromRect(held), ...snapOptions(field) });

export const snapResize = (
  start: BoardBox,
  corner: BoardCorner,
  offset: BoardPlace,
  modifiers: BoardBoxModifiers,
  field: SnapField,
  options?: Readonly<{
    drawnBox?: (rect: BoardBox) => BoardBox;
    lockY?: boolean;
  }>
) => {
  const projected = new Map<AABB, BoardBox>();
  const project = (
    nextOffset: BoardPlace,
    nextModifiers: BoardBoxModifiers
  ): AABB => {
    const box = resized(
      start,
      corner,
      nextOffset.x,
      nextOffset.y,
      nextModifiers
    );
    const bounds = aabbFromRect(box);

    projected.set(bounds, box);

    return bounds;
  };
  const drawnBox = options?.drawnBox;
  const result = snapBoundsResize({
    axes: options?.lockY ? ['x'] : ['x', 'y'],
    ...modifiers,
    handle: corner,
    initial: aabbFromRect(start),
    measureDrawnBounds: drawnBox
      ? (bounds) =>
          aabbFromRect(drawnBox(projected.get(bounds) ?? rectFromAabb(bounds)))
      : undefined,
    minSize: MIN_SHAPE_SIZE,
    offset,
    project,
    ...snapOptions(field),
  });

  return {
    guides: result.guides,
    rect: projected.get(result.bounds) ?? rectFromAabb(result.bounds),
  };
};
