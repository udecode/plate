import Link from 'next/link';

import type { Peer } from '@/lib/bench/schema';
import { cn } from '@/lib/utils';

export function PeerSwitcher({
  current,
  peers,
}: {
  current: string;
  peers: Array<Pick<Peer, 'id' | 'name'>>;
}) {
  return (
    <nav
      aria-labelledby="peer-switcher"
      className="flex flex-wrap items-center gap-1 text-sm"
    >
      <span className="mr-1 text-muted-foreground" id="peer-switcher">
        Plate vs
      </span>
      {peers.map(({ id, name }) => (
        <Link
          key={id}
          aria-current={id === current ? 'page' : undefined}
          className={cn(
            'inline-flex h-8 items-center rounded-md px-2.5 font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:h-9 max-sm:border pointer-coarse:h-9',
            id === current
              ? 'border-transparent bg-muted text-foreground'
              : 'text-muted-foreground hover:bg-surface hover:text-foreground'
          )}
          href={`/compare/${id}`}
        >
          {name}
        </Link>
      ))}
    </nav>
  );
}
