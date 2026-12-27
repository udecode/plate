'use client';

import Link from 'next/link';
import * as React from 'react';

import { useRailOverflow } from '@/hooks/use-rail-overflow';
import type { Peer } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

export function PeerSwitcher({
  current,
  peers,
}: {
  current: string;
  peers: Array<Pick<Peer, 'id' | 'name'>>;
}) {
  const railRef = React.useRef<HTMLDivElement>(null);
  const overflow = useRailOverflow(railRef);

  // Scroll only the rail, because scrollIntoView would also move the page.
  React.useLayoutEffect(() => {
    const rail = railRef.current;
    const active = rail?.querySelector<HTMLElement>('[aria-current]');

    if (!rail || !active) return;

    rail.scrollLeft =
      active.offsetLeft - (rail.clientWidth - active.offsetWidth) / 2;
  }, [current]);

  return (
    <nav
      aria-labelledby="peer-switcher"
      className="flex items-center gap-2 text-sm"
    >
      <span className="shrink-0 text-muted-foreground" id="peer-switcher">
        Plate vs
      </span>
      <div
        ref={railRef}
        className="relative -mr-4 no-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto overscroll-x-contain pr-4 data-[overflow=both]:mask-[linear-gradient(to_right,transparent,#000_2rem,#000_calc(100%-2rem),transparent)] data-[overflow=left]:mask-[linear-gradient(to_right,transparent,#000_2rem)] data-[overflow=right]:mask-[linear-gradient(to_right,#000_calc(100%-2rem),transparent)] sm:mr-0 sm:pr-0"
        data-overflow={overflow}
      >
        {peers.map(({ id, name }) => (
          <Link
            key={id}
            aria-current={id === current ? 'page' : undefined}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-md px-2.5 font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:h-10 pointer-coarse:h-10',
              id === current
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-surface hover:text-foreground'
            )}
            href={`/compare/${id}`}
          >
            {name}
          </Link>
        ))}
      </div>
    </nav>
  );
}
