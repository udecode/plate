'use client';

import * as React from 'react';

/** Keep a failed import local. React.lazy caches its result, so the next
 * mount must use a fresh lazy component after a rejection. */
export function lazyComponent<P extends object>(
  load: () => Promise<{ default: React.ComponentType<P> }>,
  {
    fallback: Fallback = () => null,
    failed: Failed = Fallback,
    lazy = React.lazy,
  }: {
    fallback?: React.ComponentType<P>;
    failed?: React.ComponentType<P>;
    lazy?: typeof React.lazy;
  } = {}
) {
  const create = () =>
    lazy(() =>
      load().catch(() => {
        current = create();
        return { default: Failed };
      })
    );
  let current = create();

  return function LazyComponent(props: P) {
    const [Component] = React.useState(() => current);
    return (
      <React.Suspense fallback={<Fallback {...props} />}>
        <Component {...props} />
      </React.Suspense>
    );
  };
}
