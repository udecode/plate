import { dequal } from 'dequal';
import { useState } from 'react';

export function useDeepCompareMemo<T>(
  factory: () => T,
  dependencies: unknown[]
) {
  const [cache, setCache] = useState<{ dependencies: unknown[]; value: T }>(
    () => ({ dependencies, value: factory() })
  );

  if (!dequal(cache.dependencies, dependencies)) {
    const next = { dependencies, value: factory() };

    setCache(next);

    return next.value;
  }

  return cache.value;
}
