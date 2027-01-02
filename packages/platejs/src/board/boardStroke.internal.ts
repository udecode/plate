import { getStroke } from 'perfect-freehand';

import { strokeOutline } from '../spatial';
import type { BoardPlace, BoardSize } from './boardGeometry.internal';
import type { BoardMemberEntry } from './boardMember.internal';
import { type BoardStyleSize, parseBoardStyle } from './boardStyle.internal';

export const drawStroke = (
  points: readonly BoardInkPoint[],
  width: BoardStyleSize,
  last: boolean
) => strokeOutline(getStroke, points, boardStrokePen(width), last);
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

const BOARD_STROKE_THINNING = 0.5;

export const boardStrokePen = (strokeWidth: BoardStyleSize = 'm') => ({
  size: BOARD_STROKE_WIDTHS[strokeWidth],
  streamline: 0.5,
  thinning: BOARD_STROKE_THINNING,
});

export const boardStrokeRadius = (
  pressure: number,
  strokeWidth: BoardStyleSize = 'm'
) =>
  BOARD_STROKE_WIDTHS[strokeWidth] *
  (0.5 - BOARD_STROKE_THINNING * (0.5 - pressure));

export const boardStrokeReach = (strokeWidth: BoardStyleSize = 'm') =>
  boardStrokeRadius(1, strokeWidth);

export const BOARD_STROKE_MAX_REACH = boardStrokeReach('xl');

/** Flat normalized array of x, y, and pressure stroke triples. */
export type BoardStrokePoints = readonly number[];

/** Rendered SVG path string and bounding dimensions for a board stroke. */
export type BoardStrokePath = Readonly<{
  height: number;
  path: string;
  width: number;
}>;

/** Single board ink sample tuple of x, y, and pressure. */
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

const insetOf = (length: number, reach: number) => Math.min(reach, length / 2);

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
    ? (entry.node.points as BoardStrokePoints)
    : undefined;

export const boardStrokeWidthOf = (entry: BoardMemberEntry): BoardStyleSize =>
  parseBoardStyle('strokeWidth', entry.node.strokeWidth) ?? 'm';

export const boardStrokePath = (
  points: BoardStrokePoints,
  { height, width }: BoardSize,
  strokeWidth: BoardStyleSize = 'm'
): BoardStrokePath => ({
  height,
  path: drawStroke(
    boardInkIn(points, { height, width, x: 0, y: 0 }, strokeWidth),
    strokeWidth,
    true
  ),
  width,
});
