'use client';

import * as React from 'react';

import { useActiveHeading } from '@/hooks/use-active-heading';
import { useRailOverflow } from '@/hooks/use-rail-overflow';
import { getLocalizedNavTitle } from '@/lib/docs-nav-helpers';
import { cn } from '@/lib/utils';

import { getNavSectionId, type NavSection } from './nav-items-filter';

export function NavItemsSectionStrip({
  label,
  locale,
  sections,
}: {
  label: string;
  locale: string;
  sections: NavSection[];
}) {
  const stripRef = React.useRef<HTMLElement>(null);
  const overflow = useRailOverflow(stripRef);
  const links = React.useMemo(
    () =>
      sections.flatMap(({ cards, group }) => {
        const id = getNavSectionId(group);

        return id
          ? [
              {
                count: cards.length,
                id,
                title: getLocalizedNavTitle(group, locale),
              },
            ]
          : [];
      }),
    [locale, sections]
  );
  const ids = React.useMemo(() => links.map((link) => link.id), [links]);
  const activeId = useActiveHeading(ids);

  // Scroll only the strip, so following the reader never moves the page.
  React.useEffect(() => {
    const strip = stripRef.current;
    const active = strip?.querySelector<HTMLElement>('[aria-current]');

    if (!strip || !active) return;

    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();

    strip.scrollTo({
      left:
        strip.scrollLeft +
        activeRect.left -
        stripRect.left -
        (stripRect.width - activeRect.width) / 2,
    });
  }, [activeId]);

  return (
    <div className="sticky top-(--header-height) z-20 -mx-4 mb-6 border-b border-border/70 bg-background sm:-mx-6">
      <nav
        ref={stripRef}
        aria-label={label}
        className="no-scrollbar min-w-0 overflow-x-auto overscroll-x-contain data-[overflow=both]:mask-[linear-gradient(to_right,transparent,#000_2.5rem,#000_calc(100%-2.5rem),transparent)] data-[overflow=left]:mask-[linear-gradient(to_right,transparent,#000_2.5rem)] data-[overflow=right]:mask-[linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)] motion-safe:scroll-smooth"
        data-overflow={overflow}
        data-slot="docs-section-strip"
      >
        <div className="flex w-max gap-1 px-4 py-1.5 sm:px-6">
          {links.map(({ count, id, title }) => {
            const active = id === activeId;

            return (
              <a
                key={id}
                aria-current={active ? 'location' : undefined}
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 font-medium text-[13px] whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-10',
                  active
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
                href={`#${id}`}
              >
                {title}
                <span
                  className={cn(
                    'text-xs font-normal tabular-nums',
                    active ? 'text-foreground/70' : 'text-muted-foreground'
                  )}
                >
                  {count}
                </span>
              </a>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
