import type {
  BoardArrowEnd,
  BoardArrowEnds,
  BoardPlace,
  BoardSize,
} from 'platejs/labs/board';

export type { BoardArrowEnd, BoardArrowEnds };

export type BoardOutline = 'diamond' | 'ellipse' | 'rectangle' | 'triangle';

export type BoardArrowTarget = Readonly<{
  outline: BoardOutline;
  place: BoardPlace;
  size: BoardSize;
}>;

const OUTLINES: readonly BoardOutline[] = [
  'diamond',
  'ellipse',
  'rectangle',
  'triangle',
];

const isOutline = (value: unknown): value is BoardOutline =>
  OUTLINES.some((outline) => outline === value);

const isBoundArrowEnd = (
  end: BoardArrowEnd
): end is Extract<BoardArrowEnd, { shape: string }> => 'shape' in end;

export const boardArrowTargetOf = ({
  geo,
  place,
  size,
}: Readonly<{
  geo?: unknown;
  place: BoardPlace;
  size: BoardSize;
}>): BoardArrowTarget => ({
  outline: isOutline(geo) ? geo : 'rectangle',
  place,
  size,
});

const cross = (a: BoardPlace, b: BoardPlace) => a.x * b.y - a.y * b.x;

const segmentHit = (
  from: BoardPlace,
  to: BoardPlace,
  a: BoardPlace,
  b: BoardPlace
) => {
  const r = { x: to.x - from.x, y: to.y - from.y };
  const s = { x: b.x - a.x, y: b.y - a.y };
  const denominator = cross(r, s);

  if (denominator === 0) return [];

  const i = { x: a.x - from.x, y: a.y - from.y };
  const t = cross(i, s) / denominator;
  const u = cross(i, r) / denominator;

  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t] : [];
};

const ellipseHits = (
  from: BoardPlace,
  to: BoardPlace,
  { place, size }: BoardArrowTarget
) => {
  const rx = size.width / 2;
  const ry = size.height / 2;
  const direction = { x: to.x - from.x, y: to.y - from.y };
  const offset = { x: from.x - place.x - rx, y: from.y - place.y - ry };
  const a =
    (direction.x * direction.x) / (rx * rx) +
    (direction.y * direction.y) / (ry * ry);
  const b =
    (direction.x * offset.x) / (rx * rx) + (direction.y * offset.y) / (ry * ry);
  const c =
    (offset.x * offset.x) / (rx * rx) + (offset.y * offset.y) / (ry * ry) - 1;
  const d = b * b - a * c;

  if (a === 0 || d < 0) return [];

  return [(-b - Math.sqrt(d)) / a, (-b + Math.sqrt(d)) / a].filter(
    (t) => t >= 0 && t <= 1
  );
};

const corners = ({ outline, place: { x, y }, size }: BoardArrowTarget) => {
  const { height: h, width: w } = size;

  if (outline === 'diamond') {
    return [
      { x: x + w / 2, y },
      { x: x + w, y: y + h / 2 },
      { x: x + w / 2, y: y + h },
      { x, y: y + h / 2 },
    ];
  }
  if (outline === 'triangle') {
    return [
      { x: x + w / 2, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
  }

  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
};

const stopAt = (from: BoardPlace, to: BoardPlace, target: BoardArrowTarget) => {
  const points = corners(target);
  const hits =
    target.outline === 'ellipse'
      ? ellipseHits(from, to, target)
      : points.flatMap((a, index) =>
          segmentHit(from, to, a, points[(index + 1) % points.length])
        );

  if (hits.length === 0) return to;

  const t = Math.min(...hits);

  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
};

export const resolveBoardArrow = (
  arrow: Readonly<{ end: BoardArrowEnd; start: BoardArrowEnd }>,
  targetOnBoard: (id: string) => BoardArrowTarget | undefined
): BoardArrowEnds => {
  const bind = (end: BoardArrowEnd) => {
    const target = isBoundArrowEnd(end) ? targetOnBoard(end.shape) : undefined;

    if (!target || !isBoundArrowEnd(end)) {
      return { aim: { x: end.x, y: end.y }, target: undefined };
    }

    return {
      aim: {
        x: target.place.x + end.anchor[0] * target.size.width,
        y: target.place.y + end.anchor[1] * target.size.height,
      },
      target,
    };
  };
  const start = bind(arrow.start);
  const end = bind(arrow.end);

  return {
    end: end.target ? stopAt(start.aim, end.aim, end.target) : end.aim,
    start: start.target ? stopAt(end.aim, start.aim, start.target) : start.aim,
  };
};
