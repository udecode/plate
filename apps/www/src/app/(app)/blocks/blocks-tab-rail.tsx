'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';

import {
  BLOCK_TAB_LABELS,
  BLOCK_TABS,
  type BlockTab,
  getTabCount,
} from './blocks-catalog';
import type { BlocksLocale } from './blocks-gallery-copy';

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
  const [overflow, setOverflow] = React.useState<RailOverflow>('none');
  const railRef = React.useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    const rail = railRef.current;
    const update = () => {
      if (rail) setOverflow(getRailOverflow(rail));
    };

    update();

    const observer = new ResizeObserver(update);

    if (rail) observer.observe(rail);
    if (rail?.firstElementChild) observer.observe(rail.firstElementChild);
    rail?.addEventListener('scroll', update, { passive: true });

    return () => {
      observer.disconnect();
      rail?.removeEventListener('scroll', update);
    };
  }, []);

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
      className="-mx-4 no-scrollbar min-w-0 snap-x snap-proximity scroll-px-10 overflow-x-auto data-[overflow=both]:[mask-image:linear-gradient(to_right,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)] data-[overflow=left]:[mask-image:linear-gradient(to_right,transparent,black_1.5rem)] data-[overflow=right]:[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] motion-safe:scroll-smooth sm:-mx-6 sm:scroll-px-10 md:mx-0 md:flex-1 md:scroll-px-0"
      data-overflow={overflow}
    >
      <div
        className="flex w-max items-center gap-5 px-4 sm:px-6 md:px-0"
        role="tablist"
      >
        {BLOCK_TABS.map((value) => {
          const active = !filtering && value === tab;

          return (
            <button
              key={value}
              aria-selected={active}
              className={cn(
                'group relative inline-flex h-10 snap-start items-center gap-1.5 rounded-t-md text-sm whitespace-nowrap transition-colors outline-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset',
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
