import { type Path, PathApi } from './path';
import { type Point, PointApi } from './point';
import { type Range, RangeApi } from './range';

/**
 * The `Location` interface is a union of the ways to refer to a specific
 * location in a document: paths, points or ranges.
 *
 * Methods will often accept a `Location` instead of requiring only a `Path`,
 * `Point` or `Range`. This eliminates the need for developers to manage
 * converting between the different interfaces in their own code base.
 */

export type Location = Path | Point | Range;

export interface LocationInterface {
  /**
   * Check if a value implements the `Location` interface.
   */
  isLocation: (value: unknown) => value is Location;

  /**
   * Check if a location is a `Path`.
   */
  isPath: (at: Location) => at is Path;

  /**
   * Check if a location is a `Point`.
   */
  isPoint: (at: Location) => at is Point;

  /**
   * Check if a location is a `Range`.
   */
  isRange: (at: Location) => at is Range;

  /**
   * Differentiate between a normal `Location` and a `Span`.
   */
  isSpan: (at: unknown) => at is Span;
}

export const LocationApi: Readonly<LocationInterface> = Object.freeze({
  isLocation(value: unknown): value is Location {
    return (
      PathApi.isPath(value) ||
      PointApi.isPoint(value) ||
      RangeApi.isRange(value)
    );
  },

  isPath(at: Location): at is Path {
    return Array.isArray(at) && (at.length === 0 || typeof at[0] === 'number');
  },

  isPoint(at: Location): at is Point {
    return (
      typeof at === 'object' &&
      at !== null &&
      !Array.isArray(at) &&
      'offset' in at &&
      'path' in at
    );
  },

  isRange(at: Location): at is Range {
    return (
      typeof at === 'object' &&
      at !== null &&
      !Array.isArray(at) &&
      'anchor' in at &&
      'focus' in at
    );
  },

  isSpan(at: unknown): at is Span {
    return (
      Array.isArray(at) &&
      at.length === 2 &&
      0 in at &&
      1 in at &&
      PathApi.isPath(at[0]) &&
      PathApi.isPath(at[1])
    );
  },
});

/**
 * The `Span` interface is a low-level way to refer to locations in nodes
 * without using `Point` which requires leaf text nodes to be present.
 */

export type Span = readonly [Path, Path];
