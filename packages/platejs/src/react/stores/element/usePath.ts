import React from 'react';

import type { Path } from '../../../facade';
import { PathApi, sameResult } from '../../../facade';
import { usePlitePath } from '../../plite-react';
import { useElementStoreContext } from './useElementStore';
import {
  MISSING_ELEMENT_STORE_VALUE,
  useElementStoreSelector,
} from './useElementStoreSelector.internal';

type BoxedPathValue<T> = Readonly<{ value: T }>;

/** Subscribe to the live path for the nearest rendered element. */
export function usePath(): Path;
/** Subscribe to a derived path value, skipping equal results. */
export function usePath<T>(
  selector: (path: Path) => T,
  options?: { equalityFn?: (left: T, right: T) => boolean }
): T;
export function usePath<T>(
  selector?: (path: Path) => T,
  options?: { equalityFn?: (left: T, right: T) => boolean }
): T | Path {
  const context = useElementStoreContext();
  const customEqualityFn = options?.equalityFn;
  const projectPlite = React.useCallback(
    (path: Path): BoxedPathValue<T | Path> => ({
      value: selector ? selector(path) : path,
    }),
    [selector]
  );
  const projectStored = React.useCallback(
    (path: Path): T | Path => (selector ? selector([...path]) : [...path]),
    [selector]
  );
  const equal = React.useCallback(
    (left: T | Path, right: T | Path) => {
      if (selector) {
        return customEqualityFn
          ? customEqualityFn(left as T, right as T)
          : sameResult(left, right);
      }

      return PathApi.equals(left as Path, right as Path);
    },
    [customEqualityFn, selector]
  );
  const equalBoxed = React.useCallback(
    (left: BoxedPathValue<T | Path>, right: BoxedPathValue<T | Path>) =>
      equal(left.value, right.value),
    [equal]
  );
  const live = usePlitePath(projectPlite, { equalityFn: equalBoxed });
  const hasPliteElement = live !== null;
  const stored = useElementStoreSelector(
    hasPliteElement ? null : context,
    'path',
    projectStored,
    equal
  );

  if (hasPliteElement) return live.value;
  if (stored !== MISSING_ELEMENT_STORE_VALUE) return stored;

  throw new Error('usePath() must be used inside a rendered element provider.');
}
