import type { NamedRootKey, RootKey } from '../interfaces/editor';
import type { Location, Span } from '../interfaces/location';
import { type Range, RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import {
  getCommonLocationRoot,
  MAIN_ROOT_KEY,
} from '../internal/root-location';
import { assertDocumentRootKey } from './change/document-change';

export { MAIN_ROOT_KEY } from '../internal/root-location';

export const assertPublicRootKey = (root: string | undefined) => {
  if (root === MAIN_ROOT_KEY) {
    throw new Error('Omit root to target the primary document.');
  }
  if (root !== undefined) assertDocumentRootKey(root);
};

export const assertPublicLocationRoot = (
  location: Location | Span | undefined
) => {
  if (!location || Array.isArray(location)) {
    return;
  }

  if ('path' in location && 'offset' in location) {
    assertPublicRootKey(location.root);
    return;
  }

  if ('anchor' in location && 'focus' in location) {
    assertPublicRootKey(location.anchor.root);
    assertPublicRootKey(location.focus.root);
  }
};

export const getReadLocationRoot = (
  ...locations: Array<Location | Span | undefined>
) => {
  for (const location of locations) {
    assertPublicLocationRoot(location);
  }

  const root = getCommonLocationRoot(...locations);

  if (root === null) {
    throw new Error('Cannot read an editor location across multiple roots.');
  }

  return root;
};

export const usesImplicitSelectionLocation = (
  options: { at?: unknown } | undefined
) => options?.at === undefined;

export const getPublicExplicitRangeRoot = (
  value: unknown
): string | undefined => {
  if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'anchor' in value &&
    'focus' in value
  ) {
    const candidate = value as Range;

    assertPublicLocationRoot(candidate);

    if (
      (candidate.anchor?.root ?? MAIN_ROOT_KEY) !==
      (candidate.focus?.root ?? MAIN_ROOT_KEY)
    ) {
      throw new Error('Cannot target multiple editor roots in one range.');
    }
  }

  if (!RangeApi.isRange(value)) {
    return undefined;
  }

  return SelectionApi.root(value);
};

export const getPublicExplicitLocationRoot = (
  location: Location | undefined
): string | undefined => {
  if (!location || Array.isArray(location)) {
    return undefined;
  }

  if ('path' in location && 'offset' in location) {
    const root = typeof location.root === 'string' ? location.root : undefined;
    assertPublicRootKey(root);

    return root;
  }

  return getPublicExplicitRangeRoot(location);
};

export const requireMutableRoot = (root: RootKey) => {
  if (root === MAIN_ROOT_KEY) {
    throw new Error('Cannot mutate the primary editor root through tx.roots.');
  }
  assertDocumentRootKey(root);
};

export const toPublicRoot = (root: RootKey): NamedRootKey | undefined =>
  root === MAIN_ROOT_KEY ? undefined : root;

/** Normalize a public root option into the private runtime root key. */
export const toInternalRoot = (root: RootKey | undefined): RootKey => {
  assertPublicRootKey(root);

  return root ?? MAIN_ROOT_KEY;
};
