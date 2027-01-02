'use client';

import * as React from 'react';

type RailOverflow = 'both' | 'left' | 'none' | 'right';

function getRailOverflow(rail: HTMLElement): RailOverflow {
  const left = rail.scrollLeft > 1;
  const right = rail.scrollLeft < rail.scrollWidth - rail.clientWidth - 1;

  if (left && right) return 'both';
  if (left) return 'left';

  return right ? 'right' : 'none';
}

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

/** Reports which edges of a horizontal rail hide more items, to fade them. */
export function useRailOverflow(railRef: React.RefObject<HTMLElement | null>) {
  const [overflow, setOverflow] = React.useState<RailOverflow>('none');

  useIsomorphicLayoutEffect(() => {
    const rail = railRef.current;

    if (!rail) return undefined;

    const update = () => setOverflow(getRailOverflow(rail));

    update();

    const observer = new ResizeObserver(update);

    observer.observe(rail);
    for (const child of rail.children) observer.observe(child);
    rail.addEventListener('scroll', update, { passive: true });

    return () => {
      observer.disconnect();
      rail.removeEventListener('scroll', update);
    };
  }, [railRef]);

  return overflow;
}
