import type { BoardPlace } from '../../../features/board';
import {
  type BoardBox,
  type BoardBoxModifiers,
  type BoardCorner,
  resized,
} from '../../../features/board/boardIndex.internal';
import { MIN_SHAPE_SIZE } from '../../../features/board/boardRatio.internal';
import {
  type AABB,
  aabbFromRect,
  rectFromAabb,
  snapBoundsMove,
  snapBoundsResize,
  type SnapGuide,
} from '../../../spatial';

const SNAP_PX = 8;

export type BoardGuide = Readonly<{
  from: BoardPlace;
  gap?: true;
  to: BoardPlace;
}>;

type SnapField = Readonly<{
  boxesIn: (area: BoardBox) => readonly BoardBox[];
  view: BoardBox;
  zoom: number;
}>;

const toBoardGuide = (guide: SnapGuide): BoardGuide =>
  guide.kind === 'gap'
    ? { from: guide.from, gap: true, to: guide.to }
    : { from: guide.from, to: guide.to };

export const snapMove = (
  held: BoardBox,
  delta: BoardPlace,
  field: SnapField
) => {
  const result = snapBoundsMove({
    delta,
    held: aabbFromRect(held),
    queryCandidates: (band) =>
      field.boxesIn(rectFromAabb(band)).map(aabbFromRect),
    thresholdPx: SNAP_PX,
    viewport: aabbFromRect(field.view),
    zoom: field.zoom,
  });

  return {
    delta: { x: result.delta.x, y: result.delta.y },
    guides: result.guides.map(toBoardGuide),
  };
};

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
    center: modifiers.center,
    handle: corner,
    initial: aabbFromRect(start),
    keepRatio: modifiers.keepRatio,
    measureDrawnBounds: drawnBox
      ? (bounds) =>
          aabbFromRect(drawnBox(projected.get(bounds) ?? rectFromAabb(bounds)))
      : undefined,
    minSize: MIN_SHAPE_SIZE,
    offset,
    project,
    queryCandidates: (band) =>
      field.boxesIn(rectFromAabb(band)).map(aabbFromRect),
    thresholdPx: SNAP_PX,
    viewport: aabbFromRect(field.view),
    zoom: field.zoom,
  });

  return {
    guides: result.guides.map(toBoardGuide),
    rect: projected.get(result.bounds) ?? rectFromAabb(result.bounds),
  };
};
