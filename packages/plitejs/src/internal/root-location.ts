import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';

/** @internal */
export const MAIN_ROOT_KEY = 'main';

// Listed rather than read from Object.prototype, so a polyfill or a host
// flag such as --disable-proto cannot change which root names pass.
const unsafeDocumentRootKeys: ReadonlySet<string> = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
]);

export const isDocumentRootKey = (root: string): boolean =>
  root.length > 0 && !unsafeDocumentRootKeys.has(root);

export function assertDocumentRootKey(root: unknown): asserts root is string {
  if (typeof root !== 'string' || !isDocumentRootKey(root)) {
    throw new Error(`Invalid document root key ${String(root)}.`);
  }
}

export function assertNamedDocumentRootKey(
  root: unknown
): asserts root is string {
  assertDocumentRootKey(root);

  if (root === MAIN_ROOT_KEY) {
    throw new Error('Omit root to target the primary document.');
  }
}

export const readNamedRootChildren = <TChildren extends readonly unknown[]>(
  roots: Readonly<Record<string, TChildren | undefined>> | undefined,
  root: string
): TChildren | undefined =>
  roots && Object.hasOwn(roots, root) ? roots[root] : undefined;

export const readDocumentRootChildren = <
  TChildren extends readonly unknown[],
  TRootChildren extends readonly unknown[] = TChildren,
>(
  document: Readonly<{
    children: TChildren;
    roots?: Readonly<Record<string, TRootChildren | undefined>>;
  }>,
  root: string
): TChildren | TRootChildren | undefined =>
  root === MAIN_ROOT_KEY
    ? document.children
    : readNamedRootChildren(document.roots, root);

export type RootVisibility = 'explicit' | 'implicit';

export type PointRootMeta = {
  root: string;
  visibility: RootVisibility;
};

export type RangeRootMeta = {
  anchor: PointRootMeta;
  focus: PointRootMeta;
  root: string | null;
};

export const getPointRoot = (
  point: Point,
  fallback = MAIN_ROOT_KEY
): PointRootMeta => ({
  root: point.root ?? fallback,
  visibility: point.root === undefined ? 'implicit' : 'explicit',
});

export const getRangeRoot = (
  range: Range,
  fallback = MAIN_ROOT_KEY
): RangeRootMeta => {
  const anchor = getPointRoot(range.anchor, fallback);
  const focus = getPointRoot(range.focus, fallback);

  return {
    anchor,
    focus,
    root: anchor.root === focus.root ? anchor.root : null,
  };
};

export const getSelectionPatchRoot = (
  patch: Partial<Range> | Range | null,
  fallback = MAIN_ROOT_KEY
): string | undefined => {
  if (!patch) {
    return undefined;
  }

  const { anchor, focus } = patch;

  if (anchor && focus) {
    return getRangeRoot({ anchor, focus }, fallback).root ?? undefined;
  }

  return anchor?.root ?? focus?.root;
};

export const getLocationRoot = (
  location: Path | Point | Range | readonly unknown[] | undefined
): string | undefined => {
  if (!location || Array.isArray(location)) {
    return undefined;
  }

  if ('path' in location && 'offset' in location) {
    return location.root;
  }

  if ('anchor' in location && 'focus' in location) {
    return getExplicitRangeLocationRoot(location) ?? undefined;
  }

  return undefined;
};

const getExplicitRangeLocationRoot = (
  range: Range
): string | null | undefined => {
  const anchorRoot = range.anchor.root;
  const focusRoot = range.focus.root;

  if ((anchorRoot ?? MAIN_ROOT_KEY) !== (focusRoot ?? MAIN_ROOT_KEY)) {
    return null;
  }

  return anchorRoot;
};

export const getCommonLocationRoot = (
  ...locations: Array<Path | Point | Range | readonly unknown[] | undefined>
): string | null | undefined => {
  let root: string | undefined;

  for (const location of locations) {
    const nextRoot =
      location &&
      !Array.isArray(location) &&
      'anchor' in location &&
      'focus' in location
        ? getExplicitRangeLocationRoot(location)
        : getLocationRoot(location);

    if (nextRoot === null) {
      return null;
    }

    if (!nextRoot) {
      continue;
    }

    if (root && root !== nextRoot) {
      return null;
    }

    root = nextRoot;
  }

  return root;
};

export const hasSelectionPatchExplicitRoot = (
  patch: Partial<Range> | Range | null
): boolean =>
  Boolean(
    patch?.anchor?.root !== undefined || patch?.focus?.root !== undefined
  );

export const getSelectionPatchInverseRoot = (
  restoredPatch: Partial<Range> | Range,
  replacedPatch: Partial<Range> | Range | null,
  fallback = MAIN_ROOT_KEY
): string | undefined => {
  if (
    !hasSelectionPatchExplicitRoot(restoredPatch) &&
    hasSelectionPatchExplicitRoot(replacedPatch)
  ) {
    return getSelectionPatchRoot(restoredPatch);
  }

  return getSelectionPatchRoot(restoredPatch, fallback);
};

export const withImplicitPointRoot = (point: Point, root: string): Point =>
  point.root === undefined ? { ...point, root } : point;

export const withImplicitRangeRoot = (range: Range, root: string): Range => ({
  anchor: withImplicitPointRoot(range.anchor, root),
  focus: withImplicitPointRoot(range.focus, root),
});

export const stripImplicitPointRoot = (
  point: Point,
  meta: PointRootMeta
): Point => {
  if (meta.visibility === 'explicit' || point.root === undefined) {
    return point;
  }

  const { root: _root, ...pointWithoutRoot } = point;

  return pointWithoutRoot;
};

export const stripImplicitRangeRoots = (
  range: Range,
  meta: RangeRootMeta
): Range => ({
  anchor: stripImplicitPointRoot(range.anchor, meta.anchor),
  focus: stripImplicitPointRoot(range.focus, meta.focus),
});

/**
 * Relate a range produced by a reader of `root`, such as decoration output, to
 * that root. Endpoints without a root belong to the reader. Returns the range
 * without roots, or `null` when an endpoint names another root.
 */
export const getReaderRange = (range: Range, root: string): Range | null => {
  const { anchor, focus } = range;

  if (anchor.root === undefined && focus.root === undefined) return range;
  if ((anchor.root ?? root) !== root || (focus.root ?? root) !== root) {
    return null;
  }

  return { ...range, ...stripLocationRoots({ anchor, focus }) };
};

export const stripLocationRoots = <TLocation extends Path | Point | Range>(
  location: TLocation
): TLocation => {
  if (Array.isArray(location)) {
    return location;
  }

  if ('path' in location && 'offset' in location) {
    const { root: _root, ...point } = location;

    return point as TLocation;
  }

  const range = location as Range;

  return {
    anchor: stripLocationRoots(range.anchor),
    focus: stripLocationRoots(range.focus),
  } as TLocation;
};
