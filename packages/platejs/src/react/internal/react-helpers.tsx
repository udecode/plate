import React from 'react';

type PossibleRef<T> = React.Ref<T> | undefined;

const setRef = <T,>(ref: PossibleRef<T>, value: T | null) => {
  if (typeof ref === 'function') return ref(value);
  if (ref !== null && ref !== undefined) ref.current = value;
};

const composeRefs =
  <T,>(...refs: Array<PossibleRef<T>>) =>
  (node: T | null) => {
    const cleanups = refs.map((ref) => setRef(ref, node));

    return cleanups.some((cleanup) => typeof cleanup === 'function')
      ? () => {
          cleanups.forEach((cleanup, index) => {
            if (typeof cleanup === 'function') cleanup();
            else setRef(refs[index], null);
          });
        }
      : undefined;
  };

export const useComposedRef = <T,>(...refs: Array<PossibleRef<T>>) =>
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Each variadic ref is a dependency and must detach independently.
  React.useCallback(composeRefs(...refs), refs);

export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' &&
  window.document != null &&
  'createElement' in window.document
    ? React.useLayoutEffect
    : React.useEffect;
