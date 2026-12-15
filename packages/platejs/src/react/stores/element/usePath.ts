import React from 'react';

import type { Path } from '../../../facade';
import { PathApi, sameResult } from '../../../facade';
import { usePlitePath } from '../../plite-react';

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
  const hasSelector = selector !== undefined;
  const customEqualityFn = options?.equalityFn;
  const projectPlite = React.useCallback(
    (path: Path): BoxedPathValue<T | Path> => ({
      value: selector ? selector(path) : path,
    }),
    [selector]
  );
  const equalBoxed = React.useCallback(
    (left: BoxedPathValue<T | Path>, right: BoxedPathValue<T | Path>) => {
      if (hasSelector) {
        return customEqualityFn
          ? customEqualityFn(left.value as T, right.value as T)
          : sameResult(left.value, right.value);
      }

      return PathApi.equals(left.value as Path, right.value as Path);
    },
    [customEqualityFn, hasSelector]
  );
  const live = usePlitePath(projectPlite, { equalityFn: equalBoxed });

  if (live !== null) return live.value;

  throw new Error('usePath() must be used inside a rendered element provider.');
}
