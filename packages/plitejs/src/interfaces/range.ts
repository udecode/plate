import { isObject } from '../utils/is-object';
import type { Location } from './location';
import { PathApi } from './path';
import { type Point, PointApi, type PointEntry } from './point';

/**
 * `Range` objects are a set of points that refer to a specific span of a
 * document. They can define a span inside a single node or can span across
 * multiple nodes.
 */
export interface Range {
  readonly anchor: Point;
  readonly focus: Point;
}

export interface RangeEdgesOptions {
  reverse?: boolean;
}

export interface RangeInterface {
  /**
   * Get the start and end points of a range, in the order in which they appear
   * in the document.
   */
  edges: (range: Range, options?: RangeEdgesOptions) => readonly [Point, Point];

  /**
   * Get the end point of a range.
   */
  end: (range: Range) => Point;

  /**
   * Check if a range is exactly equal to another.
   */
  equals: (range: Range | null, another: Range | null) => boolean;

  /**
   * Check if a range includes a path, a point or part of another range.
   */
  includes: (range: Range, target: Location) => boolean;

  /**
   * Check if a range includes another range.
   */
  surrounds: (range: Range, target: Range) => boolean;

  /**
   * Get the intersection of a range with another.
   */
  intersection: (range: Range, another: Range) => Range | null;

  /**
   * Check if a range is backward, meaning that its anchor point appears in the
   * document _after_ its focus point.
   */
  isBackward: (range: Range) => boolean;

  /**
   * Check if a range is collapsed, meaning that both its anchor and focus
   * points refer to the exact same position in the document.
   */
  isCollapsed: (range: Range) => boolean;

  /**
   * Check if a range is expanded.
   *
   * This is the opposite of [[RangeApi.isCollapsed]] and is provided for legibility.
   */
  isExpanded: (range: Range) => boolean;

  /**
   * Check if a range is forward.
   *
   * This is the opposite of [[RangeApi.isBackward]] and is provided for legibility.
   */
  isForward: (range: Range) => boolean;

  /**
   * Check if a value implements the [[Range]] interface.
   */
  isRange: (value: unknown) => value is Range;

  /**
   * Iterate through all of the point entries in a range.
   */
  points: (range: Range) => Generator<PointEntry, void, undefined>;

  /**
   * Get the start point of a range.
   */
  start: (range: Range) => Point;
}

export const RangeApi: Readonly<RangeInterface> = Object.freeze({
  edges(
    range: Range,
    options: RangeEdgesOptions = {}
  ): readonly [Point, Point] {
    const { reverse = false } = options;
    const { anchor, focus } = range;
    return RangeApi.isBackward(range) === reverse
      ? [anchor, focus]
      : [focus, anchor];
  },

  end(range: Range): Point {
    const [, end] = RangeApi.edges(range);
    return end;
  },

  equals(range: Range | null, another: Range | null): boolean {
    if (range === another) return true;
    if (!range || !another) return false;

    return (
      PointApi.equals(range.anchor, another.anchor) &&
      PointApi.equals(range.focus, another.focus)
    );
  },

  surrounds(range: Range, target: Range): boolean {
    const intersectionRange = RangeApi.intersection(range, target);
    if (!intersectionRange) {
      return false;
    }
    return RangeApi.equals(intersectionRange, target);
  },

  includes(range: Range, target: Location): boolean {
    if (RangeApi.isRange(target)) {
      if (
        RangeApi.includes(range, target.anchor) ||
        RangeApi.includes(range, target.focus)
      ) {
        return true;
      }

      const [rs, re] = RangeApi.edges(range);
      const [ts, te] = RangeApi.edges(target);
      return PointApi.isBefore(rs, ts) && PointApi.isAfter(re, te);
    }

    const [start, end] = RangeApi.edges(range);
    let isAfterStart = false;
    let isBeforeEnd = false;

    if (PointApi.isPoint(target)) {
      isAfterStart = PointApi.compare(target, start) >= 0;
      isBeforeEnd = PointApi.compare(target, end) <= 0;
    } else if (PathApi.isPath(target)) {
      isAfterStart = PathApi.compare(target, start.path) >= 0;
      isBeforeEnd = PathApi.compare(target, end.path) <= 0;
    } else {
      return false;
    }

    return isAfterStart && isBeforeEnd;
  },

  intersection(range: Range, another: Range): Range | null {
    const { anchor, focus, ...rest } = range;
    const [s1, e1] = RangeApi.edges(range);
    const [s2, e2] = RangeApi.edges(another);
    const start = PointApi.isBefore(s1, s2) ? s2 : s1;
    const end = PointApi.isBefore(e1, e2) ? e1 : e2;

    if (PointApi.isBefore(end, start)) {
      return null;
    }
    return { anchor: start, focus: end, ...rest };
  },

  isBackward(range: Range): boolean {
    const { anchor, focus } = range;
    return PointApi.isAfter(anchor, focus);
  },

  isCollapsed(range: Range): boolean {
    const { anchor, focus } = range;
    return PointApi.equals(anchor, focus);
  },

  isExpanded(range: Range): boolean {
    return !RangeApi.isCollapsed(range);
  },

  isForward(range: Range): boolean {
    return !RangeApi.isBackward(range);
  },

  isRange(value: unknown): value is Range {
    return (
      isObject(value) &&
      PointApi.isPoint(value.anchor) &&
      PointApi.isPoint(value.focus) &&
      (value.anchor.root === undefined ||
        value.focus.root === undefined ||
        value.anchor.root === value.focus.root)
    );
  },

  *points(range: Range): Generator<PointEntry, void, undefined> {
    yield [range.anchor, 'anchor'];
    yield [range.focus, 'focus'];
  },

  start(range: Range): Point {
    const [start] = RangeApi.edges(range);
    return start;
  },
});
