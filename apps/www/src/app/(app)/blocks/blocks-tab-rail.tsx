'use client';

import * as React from 'react';

import { useRailOverflow } from '@/hooks/use-rail-overflow';
import { cn } from '@/lib/utils';

import {
  BLOCK_TAB_LABELS,
  BLOCK_TABS,
  type BlockTab,
  getTabCount,
} from './blocks-catalog';
import type { BlocksLocale } from './blocks-gallery-copy';

/** Fades the clipped edges of a rail that sets `data-overflow` from `useRailOverflow`. */
export const RAIL_FADE_CLASS =
  'data-[overflow=both]:[mask-image:linear-gradient(to_right,transparent,black_3rem,black_calc(100%-3rem),transparent)] data-[overflow=left]:[mask-image:linear-gradient(to_right,transparent,black_3rem)] data-[overflow=right]:[mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]';

export function BlocksTabRail({
  filtering,
  locale,
  tab,
  onSelect,
}: {
  filtering: boolean;
  locale: BlocksLocale;
  tab: BlockTab;
  onSelect: (tab: BlockTab) => void;
}) {
  const railRef = React.useRef<HTMLDivElement>(null);
  const overflow = useRailOverflow(railRef);

  // Scroll only the rail so a tab switch never moves the page vertically.
  React.useEffect(() => {
    const rail = railRef.current;
    const active = rail?.querySelector<HTMLElement>('[data-state="active"]');

    if (!rail || !active) return;

    const railRect = rail.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const peekInset = 64;
    const clippedLeft =
      rail.scrollLeft > 1 && activeRect.left < railRect.left + peekInset;
    const clippedRight =
      rail.scrollLeft < rail.scrollWidth - rail.clientWidth - 1 &&
      activeRect.right > railRect.right - peekInset;

    if (!clippedLeft && !clippedRight) {
      return;
    }

    rail.scrollTo({
      left:
        rail.scrollLeft +
        activeRect.left -
        railRect.left -
        (railRect.width - activeRect.width) / 2,
    });
  }, [tab]);

  return (
    <div
      ref={railRef}
      className={cn(
        '-mx-4 no-scrollbar min-w-0 snap-x snap-proximity scroll-px-16 overflow-x-auto overscroll-x-contain motion-safe:scroll-smooth sm:-mx-6 md:mx-0 md:flex-1',
        RAIL_FADE_CLASS
      )}
      data-overflow={overflow}
    >
      <div
        className="flex w-max items-center gap-4 px-4 sm:gap-5 sm:px-6 md:px-0"
        role="tablist"
      >
        {BLOCK_TABS.map((value) => {
          const active = !filtering && value === tab;

          return (
            <button
              key={value}
              aria-selected={active}
              className={cn(
                'group relative inline-flex h-10 snap-start items-center gap-1.5 rounded-t-md text-sm whitespace-nowrap transition-colors outline-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset pointer-coarse:h-11',
                active
                  ? 'font-medium text-foreground after:bg-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              data-state={active ? 'active' : 'inactive'}
              role="tab"
              type="button"
              onClick={() => onSelect(value)}
            >
              {BLOCK_TAB_LABELS[value][locale]}
              <span className="hidden text-xs font-normal text-muted-foreground tabular-nums transition-colors group-hover:text-foreground sm:inline">
                {getTabCount(value)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
