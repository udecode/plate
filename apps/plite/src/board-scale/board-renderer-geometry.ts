'use client';

import type * as React from 'react';

import type { BoardCamera, BoardPoint } from './stub-board';

export type ShapeGeometry = Readonly<{
  end?: BoardPoint;
  place?: BoardPoint;
  size?: Readonly<{ height: number; width: number }>;
  start?: BoardPoint;
}>;

export type ShapeFields = ShapeGeometry &
  Readonly<{
    frame?: string;
    shapeId?: string;
    type: string;
    zIndex?: string;
  }>;

export type ShapeBox = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

export const shapeBox = (shape: ShapeGeometry): ShapeBox => {
  if (shape.start && shape.end) {
    return {
      height: Math.max(2, Math.abs(shape.end.y - shape.start.y)),
      width: Math.max(2, Math.abs(shape.end.x - shape.start.x)),
      x: Math.min(shape.start.x, shape.end.x),
      y: Math.min(shape.start.y, shape.end.y),
    };
  }

  const place = shape.place ?? { x: 0, y: 0 };

  return {
    height: shape.size?.height ?? 0,
    width: shape.size?.width ?? 0,
    x: place.x,
    y: place.y,
  };
};

const byStack = (a: ShapeFields, b: ShapeFields) => {
  const left = a.zIndex ?? '';
  const right = b.zIndex ?? '';

  if (left !== right) return left < right ? -1 : 1;

  return (a.shapeId ?? '') < (b.shapeId ?? '') ? -1 : 1;
};

const stackRanks = new WeakMap<
  readonly ShapeFields[],
  ReadonlyMap<string | undefined, number>
>();

export const stackRankOf = (
  shapes: readonly ShapeFields[],
  shape: ShapeFields
) => {
  let ranks = stackRanks.get(shapes);

  if (!ranks) {
    ranks = new Map(
      [...shapes].sort(byStack).map((each, at) => [each.shapeId, at + 1])
    );
    stackRanks.set(shapes, ranks);
  }

  return ranks.get(shape.shapeId) ?? 0;
};

export type RendererView = Readonly<{
  camera: BoardCamera;
  layer: HTMLElement | null;
  tool?: string;
  zoomLayer: HTMLElement | null;
}>;

export const transformOf = (view: RendererView | null) =>
  view?.layer && view.zoomLayer
    ? new DOMMatrixReadOnly(getComputedStyle(view.layer).transform).multiply(
        new DOMMatrixReadOnly(getComputedStyle(view.zoomLayer).transform)
      )
    : null;

export type BoardView = {
  camera: BoardCamera;
  drawnZoom: number;
  layer: HTMLDivElement | null;
  listeners: Set<(moving: boolean) => void>;
  root: string;
  zoomLayer: HTMLDivElement | null;
  drag: Readonly<{ dx: number; dy: number; id: string }> | null;
  dragged: readonly HTMLElement[];
  grab: Readonly<{
    board: BoardPoint;
    pointer: BoardPoint;
    surface: BoardPoint;
  }> | null;
  frame: number;
  identityAnimation: Animation | null;
  moved: boolean;
};

export const LOOK: Readonly<Record<string, React.CSSProperties>> = {
  boardArrow: { borderTop: '2px solid #475569', pointerEvents: 'none' },
  boardFrame: { border: '1px dashed #64748b', cursor: 'grab' },
  boardGeo: { background: '#dbeafe', border: '1px solid #60a5fa' },
  boardNote: {
    background: '#fef9c3',
    border: '1px solid #eab308',
    fontSize: 12,
    overflow: 'hidden',
  },
  boardStroke: { border: '1px solid #0f172a' },
};

// The promoted layer translates in screen pixels, and a child of it scales to
// the drawn zoom. WebKit redraws every mounted shape when the child's scale
// changes, about 157 ms a frame with 4,000 shapes mounted, and dropped most
// frames of a pan while the promoted layer kept a scale. So a zoom scales the
// promoted layer by its change from the drawn zoom while the view moves, and
// the change moves into the child once the view settles.
export const panTransform = (view: BoardView) => {
  const { x, y, zoom } = view.camera;

  return zoom === view.drawnZoom
    ? `translate(${-x * zoom}px, ${-y * zoom}px)`
    : `translate(${-x * zoom}px, ${-y * zoom}px) scale(${zoom / view.drawnZoom})`;
};

export const zoomTransform = (view: BoardView) => `scale(${view.drawnZoom})`;

export const isViewMoving = (view: BoardView) => view.frame !== 0;

export const boardPointAt = (
  view: BoardView,
  client: BoardPoint,
  surface: BoardPoint
) => ({
  x: view.camera.x + (client.x - surface.x) / view.camera.zoom,
  y: view.camera.y + (client.y - surface.y) / view.camera.zoom,
});
