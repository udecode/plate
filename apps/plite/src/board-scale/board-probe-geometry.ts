'use client';

import type { Editor, Transaction } from 'platejs';

import {
  type BoardArrowEnds,
  type BoardArrowTarget,
  boardArrowTargetOf,
  resolveBoardArrow,
} from './board-arrow';
import { type ShapeBox, shapeBox } from './board-renderer';
import type { BoardRenderer, BoardView } from './browser-cohorts';
import {
  type BoardCamera,
  type BoardFixture,
  type BoardPoint,
  type StoredNode,
  VIEWPORT,
} from './stub-board';

export type ProbeTx = Transaction;
export type ProbeEditor = Editor;

export type DragMove = {
  arrowsBehind: number;
  arrowsChecked: number;
  atPointer: boolean;
  frames: number;
  membersMissing: number;
  membersOff: number;
  ms: number;
  snapped: boolean;
};

export type ScreenRect = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

export const FRAME_MS = 17;
export const QUARTER_FRAME_SLACK = 0.25;
export const SNAP_SCREEN_PX = 8;
export const SNAP_TARGET_SCREEN_PX = 100;
export const ABOVE_ARROWS_PX = 10;

export const keydownSpreadMs = (key: number) => (key * 7) % FRAME_MS;

export const cameraFor = (
  view: BoardView,
  fixture: BoardFixture,
  offset: BoardPoint = { x: 0, y: 0 }
): BoardCamera => {
  if (view === 'dense') return fixture.camera;
  if (view === 'origin') return { x: -offset.x, y: -offset.y, zoom: 1 };

  const [index] = fixture.typed.textPath;
  const shape = (
    fixture.value.roots?.[fixture.typed.root] as
      | readonly StoredNode[]
      | undefined
  )?.[index];

  if (!shape) throw new Error(`no shape at ${fixture.typed.root} [${index}]`);
  const box = shapeBox(shape);

  return {
    x: box.x + box.width / 2 - VIEWPORT.width / 2,
    y: box.y + box.height / 2 - VIEWPORT.height / 2,
    zoom: 1,
  };
};

export const shapesById = (shapes: readonly StoredNode[]) =>
  new Map(shapes.map((shape) => [shape.shapeId ?? '', shape]));

export const targetsOf =
  (
    shapes: ReadonlyMap<string, StoredNode>,
    carried: ReadonlySet<string> = new Set(),
    delta: BoardPoint = { x: 0, y: 0 }
  ) =>
  (id: string): BoardArrowTarget | undefined => {
    const shape = shapes.get(id);

    if (!shape?.place || !shape.size) return undefined;
    const shift = carried.has(id) ? delta : { x: 0, y: 0 };

    return boardArrowTargetOf({
      place: { x: shape.place.x + shift.x, y: shape.place.y + shift.y },
      size: shape.size,
    });
  };

export const drawnEnds = (
  shape: StoredNode,
  targetOf: (id: string) => BoardArrowTarget | undefined
) =>
  shape.start && shape.end
    ? resolveBoardArrow({ end: shape.end, start: shape.start }, targetOf)
    : null;

export const spanOf = ({ end, start }: BoardArrowEnds): ShapeBox => ({
  height: Math.abs(end.y - start.y),
  width: Math.abs(end.x - start.x),
  x: Math.min(start.x, end.x),
  y: Math.min(start.y, end.y),
});

export const drawnBox = (
  shape: StoredNode,
  targetOf: (id: string) => BoardArrowTarget | undefined
) => {
  const ends = drawnEnds(shape, targetOf);

  return ends ? spanOf(ends) : shapeBox(shape);
};

export const percentile = (values: readonly number[], ratio: number) => {
  const sorted = [...values].sort((left, right) => left - right);

  return sorted[
    Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)
  ];
};

export const nextFrame = () =>
  new Promise<number>((resolve) => {
    requestAnimationFrame(resolve);
  });

export const measureFrameInterval = async () => {
  const stamps: number[] = [];

  for (let frame = 0; frame < 61; frame++) stamps.push(await nextFrame());

  return percentile(
    stamps.slice(1).map((stamp, index) => stamp - stamps[index]),
    0.5
  );
};

export const lined = (shape: StoredNode) =>
  shape.type !== 'boardArrow' && shape.type !== 'boardStroke';

export const snapOracle = (
  held: ShapeBox,
  raw: BoardPoint,
  targets: readonly ShapeBox[],
  view: ShapeBox,
  zoom: number
): BoardPoint => {
  const reach = SNAP_SCREEN_PX / zoom;
  const moved = { ...held, x: held.x + raw.x, y: held.y + raw.y };
  const out = { ...raw };

  for (const [axis, size] of [
    ['x', 'width'],
    ['y', 'height'],
  ] as const) {
    if (
      moved[axis] - reach > view[axis] + view[size] ||
      view[axis] > moved[axis] + moved[size] + reach
    ) {
      continue;
    }

    let best: { gap: number; to: number } | undefined;

    for (const box of targets) {
      for (const along of [0, 0.5, 1]) {
        for (const at of [0, 0.5, 1]) {
          const value = box[axis] + box[size] * along;
          const gap = value - (moved[axis] + moved[size] * at);

          if (
            Math.abs(gap) <= reach &&
            (!best ||
              Math.abs(gap) < Math.abs(best.gap) ||
              (Math.abs(gap) === Math.abs(best.gap) && gap > best.gap))
          ) {
            best = { gap, to: value - (held[axis] + held[size] * at) };
          }
        }
      }
    }
    if (best) out[axis] = best.to;
  }

  return out;
};

export const boxesMeet = (a: ShapeBox, b: ShapeBox) =>
  a.x <= b.x + b.width &&
  b.x <= a.x + a.width &&
  a.y <= b.y + b.height &&
  b.y <= a.y + a.height;

export const fullyIn = (box: ShapeBox, view: ScreenRect) =>
  box.x >= view.left &&
  box.x + box.width <= view.right &&
  box.y >= view.top &&
  box.y + box.height <= view.bottom;

export const lineEndKey = (x: number, y: number) =>
  `${x.toFixed(1)},${y.toFixed(1)}`;

export const viewRect = (camera: BoardCamera) => ({
  bottom: camera.y + VIEWPORT.height / camera.zoom,
  left: camera.x,
  right: camera.x + VIEWPORT.width / camera.zoom,
  top: camera.y,
});

export const screenRect = (
  box: ShapeBox,
  surface: DOMRect,
  camera: BoardCamera
): ScreenRect => {
  const left = surface.left + (box.x - camera.x) * camera.zoom;
  const top = surface.top + (box.y - camera.y) * camera.zoom;

  return {
    bottom: top + box.height * camera.zoom,
    left,
    right: left + box.width * camera.zoom,
    top,
  };
};

export const rectOff = (rect: ScreenRect, want: ScreenRect, slack: number) =>
  (['left', 'top', 'right', 'bottom'] as const).some(
    (edge) => Math.abs(rect[edge] - want[edge]) > slack
  );

export const screenPoint = (
  point: BoardPoint,
  surface: DOMRect,
  camera: BoardCamera
): BoardPoint => ({
  x: surface.left + (point.x - camera.x) * camera.zoom,
  y: surface.top + (point.y - camera.y) * camera.zoom,
});

export const endsOff = (
  got: BoardArrowEnds,
  want: BoardArrowEnds,
  slack: number
) =>
  Math.abs(got.start.x - want.start.x) > slack ||
  Math.abs(got.start.y - want.start.y) > slack ||
  Math.abs(got.end.x - want.end.x) > slack ||
  Math.abs(got.end.y - want.end.y) > slack;

export const arrowScreenEnds = (element: Element): BoardArrowEnds | null => {
  const shape =
    typeof (element as SVGGeometryElement).getPointAtLength === 'function'
      ? (element as SVGGeometryElement)
      : element.querySelector<SVGPathElement>('svg path');

  if (!shape || !shape.getAttribute('d')) {
    return null;
  }

  const matrix = shape.getScreenCTM();

  if (!matrix) return null;

  const at = (length: number) =>
    DOMPoint.fromPoint(shape.getPointAtLength(length)).matrixTransform(matrix);

  return { end: at(shape.getTotalLength()), start: at(0) };
};

export const arrowScreenRect = (
  element: Element,
  renderer: BoardRenderer
): ScreenRect | null => {
  if (renderer === 'stub') return element.getBoundingClientRect();
  const ends = arrowScreenEnds(element);

  if (!ends) return null;

  return {
    bottom: Math.max(ends.start.y, ends.end.y),
    left: Math.min(ends.start.x, ends.end.x),
    right: Math.max(ends.start.x, ends.end.x),
    top: Math.min(ends.start.y, ends.end.y),
  };
};

export const placeError = ({
  camera,
  element,
  renderer,
  shape,
  surface,
  targetOf,
}: Readonly<{
  camera: BoardCamera;
  element: HTMLElement;
  renderer: BoardRenderer;
  shape: StoredNode;
  surface: DOMRect;
  targetOf: (id: string) => BoardArrowTarget | undefined;
}>) => {
  const ends = drawnEnds(shape, targetOf);

  if (ends && renderer !== 'stub') {
    const got = arrowScreenEnds(element);

    if (!got) return `${element.dataset.shapeId} has no drawn path`;
    const want = {
      end: screenPoint(ends.end, surface, camera),
      start: screenPoint(ends.start, surface, camera),
    };
    const at = ({ end, start }: BoardArrowEnds) =>
      `${start.x.toFixed(1)},${start.y.toFixed(1)} to ${end.x.toFixed(1)},${end.y.toFixed(1)}`;

    return endsOff(got, want, 0.75)
      ? `${element.dataset.shapeId} at ${at(got)} not ${at(want)}`
      : null;
  }
  const rect = element.getBoundingClientRect();
  const want = screenRect(drawnBox(shape, targetOf), surface, camera);
  const arrow = Boolean(shape.start && shape.end);
  const at = (box: ScreenRect) =>
    `${box.left.toFixed(1)},${box.top.toFixed(1)}${arrow ? ` to ${box.right.toFixed(1)},${box.bottom.toFixed(1)}` : ''}`;
  const off = arrow
    ? rectOff(rect, want, 0.75)
    : Math.abs(rect.left - want.left) > 0.75 ||
      Math.abs(rect.top - want.top) > 0.75;

  return off
    ? `${element.dataset.shapeId} at ${at(rect)} not ${at(want)}`
    : null;
};
