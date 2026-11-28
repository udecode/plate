import React from 'react';

import type { Path } from '../../../facade';
import { PathApi, sameResult } from '../../../facade';
import { useElementPath, useOptionalElement } from '../../plite-react';
import { useElementStoreContext } from './useElementStore';
import { useElementStoreSelector } from './useElementStoreSelector.internal';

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
  const hasPliteElement = useOptionalElement() !== null;
  const context = useElementStoreContext();
  const customEqualityFn = options?.equalityFn;
  const project = React.useCallback(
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
  const live = useElementPath(project, { equalityFn: equal });
  const stored = useElementStoreSelector(
    hasPliteElement ? null : context,
    'path',
    project,
    equal
  );

  if (hasPliteElement) return live as T | Path;
  if (context?.runtime.getState().path) return stored as T | Path;

  throw new Error('usePath() must be used inside a rendered element provider.');
}
