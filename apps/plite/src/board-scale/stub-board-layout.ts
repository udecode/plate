import {
  type BoardFixture,
  type BoardPoint,
  type BoardValue,
  PITCH,
  SIZE,
  type StoredNode,
  type StoredValue,
  VIEWPORT,
} from './stub-board-types.ts';

export type Grid = Readonly<{ columns: number; pitch: BoardPoint }>;

const DENSE_PITCH = { x: SIZE.width + 10, y: SIZE.height + 10 } as const;
const BOARD_ORIGIN: BoardPoint = { x: 0, y: 0 };

export const textLeaf = (value: string) => [{ text: value }];

export const paragraphNode = (value: string) => ({
  children: textLeaf(value),
  type: 'paragraph',
});

export const gridOf = (count: number, dense: boolean): Grid =>
  dense
    ? {
        columns: Math.ceil(
          Math.sqrt(
            (count * VIEWPORT.width * DENSE_PITCH.y) /
              (VIEWPORT.height * DENSE_PITCH.x)
          )
        ),
        pitch: DENSE_PITCH,
      }
    : { columns: Math.max(8, Math.ceil(Math.sqrt(count))), pitch: PITCH };

export const gridPlace = (index: number, { columns, pitch }: Grid) => ({
  x: (index % columns) * pitch.x,
  y: Math.floor(index / columns) * pitch.y,
});

export const spanOf = (start: BoardPoint, end: BoardPoint) => ({
  place: { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y) },
  size: {
    height: Math.max(2, Math.abs(end.y - start.y)),
    width: Math.max(2, Math.abs(end.x - start.x)),
  },
});

export const crossingPlaces = (rowCenters: readonly number[], grid: Grid) =>
  rowCenters.flatMap((center) => {
    const y = center - SIZE.height / 2;
    const width = grid.columns * grid.pitch.x;

    return [
      { x: -width - SIZE.width, y },
      { x: 2 * width, y },
    ];
  });

export const shiftBoardFixture = (
  fixture: BoardFixture,
  by: BoardPoint
): BoardFixture => {
  const shift = <P extends BoardPoint>(point: P): P => ({
    ...point,
    x: point.x - by.x,
    y: point.y - by.y,
  });
  const roots = Object.fromEntries(
    Object.entries(fixture.value.roots ?? {}).map(([name, shapes]) => [
      name,
      shapes.map((shape) => {
        const { end, place, start } = shape as {
          end?: BoardPoint;
          place?: BoardPoint;
          start?: BoardPoint;
        };

        return {
          ...shape,
          ...(place ? { place: shift(place) } : {}),
          ...(start ? { start: shift(start) } : {}),
          ...(end ? { end: shift(end) } : {}),
        };
      }),
    ])
  );

  return { ...fixture, value: { ...fixture.value, roots } };
};

const mapRoots = (
  value: BoardValue,
  map: (
    shapes: ReadonlyArray<Record<string, unknown>>
  ) => Array<Record<string, unknown>>
): BoardValue => ({
  ...value,
  roots: Object.fromEntries(
    Object.entries(value.roots ?? {}).map(([name, shapes]) => [
      name,
      map(shapes),
    ])
  ),
});

export const toShippedValue = (value: BoardValue): BoardValue =>
  mapRoots(value, (shapes) => {
    const origins = new Map(
      shapes.flatMap((shape) =>
        shape.type === 'boardFrame'
          ? [[shape.shapeId, (shape as StoredNode).place] as const]
          : []
      )
    );

    return shapes.map((shape) => {
      const { place } = shape as StoredNode;

      if (shape.type === 'boardArrow') {
        const { place: _place, size: _size, ...ends } = shape;

        return ends;
      }
      if (shape.type === 'boardFrame' && place) {
        return {
          ...shape,
          place: { origin: { x: place.x, y: place.y }, x: place.x, y: place.y },
        };
      }
      const { frame, ...rest } = shape;

      if (typeof frame !== 'string' || !place) return shape;

      const origin = origins.get(frame) ?? BOARD_ORIGIN;

      return {
        ...rest,
        place: {
          frame,
          frameOrigin: { x: origin.x, y: origin.y },
          x: place.x - origin.x,
          y: place.y - origin.y,
        },
      };
    });
  });

export const toShippedStorage = (fixture: BoardFixture): BoardFixture => ({
  ...fixture,
  value: toShippedValue(fixture.value),
});

export const toStubLayout = (value: StoredValue): StoredValue =>
  mapRoots(value as BoardValue, (shapes) => {
    const origins = new Map(
      shapes.flatMap((shape) => {
        const { place } = shape as StoredNode;

        return shape.type === 'boardFrame' && place?.origin
          ? [[shape.shapeId, place.origin] as const]
          : [];
      })
    );

    return shapes.map((shape) => {
      const { place } = shape as StoredNode;

      if (!place?.frame || !place.frameOrigin) return shape;

      const origin = origins.get(place.frame) ?? place.frameOrigin;

      return {
        ...shape,
        frame: place.frame,
        place: { x: origin.x + place.x, y: origin.y + place.y },
      };
    });
  });

export const buildFlatFixture = (blocks: number) => ({
  textPath: [Math.floor(blocks / 2), 0],
  value: {
    children: Array.from({ length: blocks }, (_value, index) =>
      paragraphNode(`Line ${index}`)
    ),
  } satisfies BoardValue,
});
