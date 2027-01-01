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
  let resolved: React.ComponentType<P> | null = null;
  const create = () =>
    lazy(() =>
      load().then(
        (mod) => {
          resolved = mod.default;
          return mod;
        },
        () => {
          current = create();
          return { default: Failed };
        }
      )
    );
  let current = create();

  return function LazyComponent(props: P) {
    const [mount] = React.useState(() =>
      resolved
        ? { Component: resolved, immediate: true }
        : { Component: current, immediate: false }
    );
    const { Component, immediate } = mount;
    if (immediate) {
      return <Component {...props} />;
    }
    return (
      <React.Suspense fallback={<Fallback {...props} />}>
        <Component {...props} />
      </React.Suspense>
    );
  };
}
