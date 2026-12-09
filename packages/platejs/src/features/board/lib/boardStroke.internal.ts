import { strokeOutline } from '../../../internal/penStroke.internal';
import type { BoardMemberEntry } from './boardMember.internal';
import type { BoardPlace, BoardSize } from './boardShape.internal';
import { type BoardStyleSize, parseBoardStyle } from './boardStyle.internal';

export const BOARD_STROKE_TYPE = 'boardStroke';

/**
 * The `size` perfect-freehand draws a pen line at for each named width, in
 * board units: the line's width at half pressure.
 */
export const BOARD_STROKE_WIDTHS: Readonly<Record<BoardStyleSize, number>> = {
  l: 14,
  m: 8,
  s: 4,
  xl: 22,
};

/** How much thinner perfect-freehand draws a pen line as its pressure falls. */
const BOARD_STROKE_THINNING = 0.5;

/** The pen perfect-freehand draws a board line with for `strokeWidth`. */
export const boardStrokePen = (strokeWidth: BoardStyleSize = 'm') => ({
  size: BOARD_STROKE_WIDTHS[strokeWidth],
  streamline: 0.5,
  thinning: BOARD_STROKE_THINNING,
});

/** perfect-freehand's radius of a pen line at a point of `pressure`. */
export const boardStrokeRadius = (
  pressure: number,
  strokeWidth: BoardStyleSize = 'm'
) =>
  BOARD_STROKE_WIDTHS[strokeWidth] *
  (0.5 - BOARD_STROKE_THINNING * (0.5 - pressure));

/**
 * How far a pen line of `strokeWidth` reaches past its points at full
 * pressure, and so how far its box reaches past them on each side.
 */
export const boardStrokeReach = (strokeWidth: BoardStyleSize = 'm') =>
  boardStrokeRadius(1, strokeWidth);

/** The default medium stroke reach (`m`). */
export const BOARD_STROKE_REACH = boardStrokeReach('m');

/** The widest stroke reach (`xl`), for spatial-tree search expansion. */
export const BOARD_STROKE_MAX_REACH = boardStrokeReach('xl');

/**
 * A stroke's stored `points`: flat `[x, y, pressure]` triples, each number in
 * [0, 1], with `x` and `y` fractions of the stroke's box inset by
 * `boardStrokeReach(strokeWidth)`, or by half a side shorter than twice that.
 */
export type BoardStrokePoints = readonly number[];

/** Where a stroke draws: an SVG path over a box of `width` by `height`. */
export type BoardStrokePath = Readonly<{
  height: number;
  path: string;
  width: number;
}>;

/** A point of a pen line in board coordinates, with its pressure from 0 to 1. */
export type BoardInkPoint = readonly [x: number, y: number, pressure: number];

export const isBoardStrokePoints = (
  value: unknown
): value is BoardStrokePoints =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length % 3 === 0 &&
  value.every(
    (item) =>
      typeof item === 'number' &&
      Number.isFinite(item) &&
      item >= 0 &&
      item <= 1
  );

// A box narrower than twice the reach keeps its line on its middle.
const insetOf = (length: number, reach: number) => Math.min(reach, length / 2);

/** Where a stroke's stored `points` draw in `box`, as board points. */
export const boardInkIn = (
  points: BoardStrokePoints,
  box: BoardPlace & BoardSize,
  strokeWidth: BoardStyleSize = 'm'
) => {
  const reach = boardStrokeReach(strokeWidth);
  const x = insetOf(box.width, reach);
  const y = insetOf(box.height, reach);
  const ink: BoardInkPoint[] = [];

  for (let at = 0; at < points.length; at += 3) {
    ink.push([
      box.x + x + points[at] * (box.width - 2 * x),
      box.y + y + points[at + 1] * (box.height - 2 * y),
      points[at + 2],
    ]);
  }

  return ink;
};

export const boardStrokePointsOf = (
  entry: BoardMemberEntry,
  strokeType: string | undefined
): BoardStrokePoints | undefined =>
  entry.node.type === strokeType && Array.isArray(entry.node.points)
    ? entry.node.points
    : undefined;

export const boardStrokeWidthOf = (entry: BoardMemberEntry): BoardStyleSize =>
  parseBoardStyle('strokeWidth', entry.node.strokeWidth) ?? 'm';

export const boardStrokePath = (
  points: BoardStrokePoints,
  { height, width }: BoardSize,
  strokeWidth: BoardStyleSize = 'm'
): BoardStrokePath => ({
  height,
  path: strokeOutline(
    boardInkIn(points, { height, width, x: 0, y: 0 }, strokeWidth),
    boardStrokePen(strokeWidth),
    true
  ),
  width,
});
